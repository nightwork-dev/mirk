import {
  assertSameSearchFields,
  assertValidFieldWeightValues,
  fieldWeightsFor,
  normalizeSearchDocument,
  type AsyncSearchStore,
  type SearchDocument,
  type SearchOptions,
  type SearchResult,
} from "@mirk/store/search";

import { facetHostOf, PostgresRangeError, PostgresValueError, type PostgresAdapter, type PostgresFacetHost } from "./postgres-adapter.js";
import { documentVectorText, frequencyJson, lexemes, queryTerms } from "./search-text.js";

// ─── PostgreSQL full-text search facet ──────────────────────────────────────
// Matching is tsvector @@ tsquery over a GIN index. Ranking is the same bm25
// as the in-memory reference (k1 = 1.2, b = 0.75, FTS5's idf floor), computed
// in SQL from stored per-field term counts, because ts_rank orders
// differently and cannot weight more than four fields. Collection statistics
// (document count, total length) are kept in step with every write.

const BATCH_SIZE = 500;
const K1 = 1.2;
const B = 0.75;
const IDF_FLOOR = 1e-6;

/** The layout version this code writes and reads. A database marked with a
 *  higher number was written by a newer release and is refused. */
const FORMAT_VERSION = 1;

export type PostgresSearchErrorCode = "unsupported-format" | "index-missing";

/** Thrown when the facet's tables cannot be used as they are. */
export class PostgresSearchError extends Error {
  declare readonly name: "PostgresSearchError";
  constructor(readonly code: PostgresSearchErrorCode, message: string) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
Object.defineProperty(PostgresSearchError.prototype, "name", { value: "PostgresSearchError", writable: true, configurable: true, enumerable: false });

interface PreparedDoc {
  id: string;
  meta: string | null;
  length: number;
  frequencies: string;
  vector: string;
}

export class PostgresSearch implements AsyncSearchStore {
  private readonly collections: string;
  private readonly docs: string;

  private constructor(private readonly host: PostgresFacetHost) {
    const schema = `"${host.schema.replaceAll('"', '""')}"`;
    this.collections = `${schema}.search_collections`;
    this.docs = `${schema}.search_docs`;
  }

  /** Create the facet's tables in the adapter's schema if they are missing.
   *  The role needs permission to create them, as for the adapter's own. */
  static async open(adapter: PostgresAdapter): Promise<PostgresSearch> {
    const search = new PostgresSearch(facetHostOf(adapter));
    await search.host.write(async () => {
      const marker = `"${search.host.schema.replaceAll('"', '""')}".search_format`;
      await search.host.query(`CREATE TABLE IF NOT EXISTS ${marker} (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL)`);
      await search.host.query(`INSERT INTO ${marker} (id, version) VALUES (1, ${FORMAT_VERSION}) ON CONFLICT (id) DO NOTHING`);
      const found = await search.host.query<{ version: number }>(`SELECT version FROM ${marker} WHERE id = 1`);
      if (found.rows[0]!.version > FORMAT_VERSION) {
        throw new PostgresSearchError(
          "unsupported-format",
          `The search tables are format ${found.rows[0]!.version}; this release reads format ${FORMAT_VERSION}. Upgrade @mirk/store-postgres.`,
        );
      }
      await search.host.query(`
        CREATE TABLE IF NOT EXISTS ${search.collections} (
          collection TEXT PRIMARY KEY,
          fields TEXT[] NOT NULL,
          doc_count BIGINT NOT NULL DEFAULT 0,
          total_length BIGINT NOT NULL DEFAULT 0
        )`);
      await search.host.query(`
        CREATE TABLE IF NOT EXISTS ${search.docs} (
          collection TEXT NOT NULL,
          id TEXT NOT NULL,
          meta JSONB,
          doc_length INTEGER NOT NULL,
          frequencies JSONB NOT NULL,
          vector TSVECTOR NOT NULL,
          PRIMARY KEY (collection, id)
        )`);
      await search.host.query(`CREATE INDEX IF NOT EXISTS search_docs_vector_gin ON ${search.docs} USING GIN (vector)`);
      // IF NOT EXISTS skips silently when another relation holds the name.
      const present = await search.host.query(
        `SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_am am ON am.oid = c.relam
         WHERE i.indrelid = $1::regclass AND am.amname = 'gin' AND i.indnatts = 1 AND i.indkey[0] = (
           SELECT attnum FROM pg_attribute WHERE attrelid = $1::regclass AND attname = 'vector')`,
        [search.docs],
      );
      if (present.rows.length === 0) {
        throw new PostgresSearchError("index-missing", `${search.docs} has no GIN index on "vector"; a relation named search_docs_vector_gin may be in the way.`);
      }
    });
    return search;
  }

  index<M extends Record<string, unknown> = Record<string, unknown>>(collection: string, doc: SearchDocument<M>): Promise<void> {
    return this.indexMany(collection, [doc]);
  }

  async indexMany<M extends Record<string, unknown> = Record<string, unknown>>(
    collection: string,
    docs: ReadonlyArray<SearchDocument<M>>,
  ): Promise<void> {
    this.host.assertOpen();
    if (docs.length === 0) return;
    const normalized = docs.map((doc) => normalizeSearchDocument(doc));
    const names = normalized[0]!.names;
    for (const entry of normalized) assertSameSearchFields(names, entry.names, collection);
    // A later document with the same id replaces an earlier one in the batch.
    const byId = new Map<string, PreparedDoc>();
    for (const [index, doc] of docs.entries()) {
      const tokenLists = names.map((name) => lexemes(normalized[index]!.values[name] ?? ""));
      byId.set(doc.id, {
        id: doc.id,
        meta: encodeMeta(doc.meta),
        length: tokenLists.reduce((sum, tokens) => sum + tokens.length, 0),
        frequencies: frequencyJson(tokenLists),
        vector: documentVectorText(tokenLists),
      });
    }
    const prepared = [...byId.values()];
    await this.host.write(async () => {
      const existing = await this.host.query<{ fields: string[] }>(
        `SELECT fields FROM ${this.collections} WHERE collection = $1`,
        [collection],
      );
      if (existing.rows.length > 0) assertSameSearchFields(existing.rows[0]!.fields, names, collection);
      else {
        await this.host.query(`INSERT INTO ${this.collections} (collection, fields) VALUES ($1, $2)`, [collection, names]);
      }
      for (let start = 0; start < prepared.length; start += BATCH_SIZE) {
        await this.writeBatch(collection, prepared.slice(start, start + BATCH_SIZE));
      }
    });
  }

  private async writeBatch(collection: string, batch: PreparedDoc[]): Promise<void> {
    await this.host.query(
      `WITH incoming AS (
         SELECT t.id, t.meta::jsonb AS meta, t.doc_length, t.frequencies::jsonb AS frequencies, t.vector::tsvector AS vector
         FROM unnest($2::text[], $3::text[], $4::int[], $5::text[], $6::text[]) AS t(id, meta, doc_length, frequencies, vector)
       ), previous AS (
         SELECT d.doc_length FROM ${this.docs} d JOIN incoming USING (id) WHERE d.collection = $1
       ), written AS (
         INSERT INTO ${this.docs} (collection, id, meta, doc_length, frequencies, vector)
         SELECT $1, id, meta, doc_length, frequencies, vector FROM incoming
         ON CONFLICT (collection, id) DO UPDATE SET
           meta = excluded.meta, doc_length = excluded.doc_length,
           frequencies = excluded.frequencies, vector = excluded.vector
         RETURNING 1
       )
       UPDATE ${this.collections} SET
         doc_count = doc_count + (SELECT count(*) FROM written) - (SELECT count(*) FROM previous),
         total_length = total_length + (SELECT coalesce(sum(doc_length), 0) FROM incoming) - (SELECT coalesce(sum(doc_length), 0) FROM previous)
       WHERE collection = $1`,
      [
        collection,
        batch.map((doc) => doc.id),
        batch.map((doc) => doc.meta),
        batch.map((doc) => doc.length),
        batch.map((doc) => doc.frequencies),
        batch.map((doc) => doc.vector),
      ],
    );
  }

  async remove(collection: string, id: string): Promise<boolean> {
    this.host.assertOpen();
    return this.host.write(async () => {
      const result = await this.host.query<{ removed: string }>(
        `WITH gone AS (DELETE FROM ${this.docs} WHERE collection = $1 AND id = $2 RETURNING doc_length),
         counted AS (
           UPDATE ${this.collections} SET doc_count = doc_count - 1, total_length = total_length - (SELECT doc_length FROM gone)
           WHERE collection = $1 AND EXISTS (SELECT 1 FROM gone)
         )
         SELECT count(*) AS removed FROM gone`,
        [collection, id],
      );
      return Number(result.rows[0]!.removed) > 0;
    });
  }

  async search<M extends Record<string, unknown> = Record<string, unknown>>(
    collection: string,
    query: string,
    opts?: SearchOptions,
  ): Promise<SearchResult<M>[]> {
    this.host.assertOpen();
    assertValidFieldWeightValues(opts?.fieldWeights);
    const limit = resolveLimit(opts?.limit);
    const terms = queryTerms(query);
    if (terms.length === 0) return [];
    const stored = await this.host.query<{ fields: string[] }>(
      `SELECT fields FROM ${this.collections} WHERE collection = $1`,
      [collection],
    );
    if (stored.rows.length === 0) return [];
    const weights = fieldWeightsFor(stored.rows[0]!.fields, opts?.fieldWeights);
    if (limit === 0) return [];
    const values: unknown[] = [collection, terms, weights];
    // Weighted count of a term: sum of weight * count over the fields, in field order.
    const weighted = weights.map((_, field) => `coalesce((c.counts ->> ${field})::float8, 0) * ($3::float8[])[${field + 1}]`).join(" + ");
    const conditions: string[] = [];
    for (const [field, expected] of Object.entries(opts?.filter?.where ?? {})) {
      values.push(field, JSON.stringify(expected));
      conditions.push(`(coalesce(d.meta, '{}'::jsonb) -> $${values.length - 1}) = $${values.length}::jsonb`);
    }
    let limitSql = "";
    if (limit !== Infinity) {
      values.push(limit);
      limitSql = `LIMIT $${values.length}`;
    }
    const result = await this.host.query<{ id: string; meta: M | null; score: number }>(
      `WITH stats AS MATERIALIZED (
         SELECT doc_count::float8 AS n, total_length::float8 / nullif(doc_count, 0) AS avg_length
         FROM ${this.collections} WHERE collection = $1
       ), query_terms AS MATERIALIZED (
         SELECT term COLLATE "C" AS term, ord FROM unnest($2::text[]) WITH ORDINALITY AS u(term, ord)
       ), matching AS MATERIALIZED (
         SELECT string_agg(DISTINCT quote_literal(term), ' | ')::tsquery AS query FROM query_terms
       ), doc_freq AS MATERIALIZED (
         SELECT q.term, (SELECT count(*) FROM ${this.docs} d WHERE d.collection = $1 AND d.vector @@ quote_literal(q.term)::tsquery) AS df
         FROM (SELECT DISTINCT term FROM query_terms) q
       ), idf AS MATERIALIZED (
         SELECT t.term, t.ord,
                CASE WHEN ln((stats.n - f.df + 0.5) / (f.df + 0.5)) <= 0 THEN ${IDF_FLOOR}
                     ELSE ln((stats.n - f.df + 0.5) / (f.df + 0.5)) END AS idf
         FROM query_terms t JOIN doc_freq f USING (term) CROSS JOIN stats WHERE f.df > 0
       )
       SELECT d.id, d.meta, scored.score
       FROM ${this.docs} d, stats, matching
       CROSS JOIN LATERAL (
         SELECT sum(i.idf * (w.weighted * ${K1 + 1}) / (w.weighted + ${K1} * (1 - ${B} + ${B} * (CASE WHEN stats.avg_length > 0 THEN d.doc_length / stats.avg_length ELSE 0 END)))
                    ORDER BY i.ord) AS score
         FROM idf i
         CROSS JOIN LATERAL (SELECT d.frequencies -> i.term AS counts) c
         CROSS JOIN LATERAL (SELECT ${weighted} AS weighted) w
         WHERE c.counts IS NOT NULL
       ) scored
       WHERE d.collection = $1 AND d.vector @@ matching.query AND scored.score IS NOT NULL
         ${conditions.map((condition) => `AND ${condition}`).join(" ")}
       ORDER BY scored.score DESC, d.id COLLATE "C"
       ${limitSql}`,
      values,
    );
    return result.rows.map((row) => ({ id: row.id, score: row.score, meta: (row.meta ?? {}) as M }));
  }
}

function encodeMeta(meta: unknown): string | null {
  if (meta === undefined) return null;
  try {
    return JSON.stringify(meta) ?? null;
  } catch {
    throw new PostgresValueError("not-json-serializable", "Search meta must be JSON-serializable.");
  }
}

/** The reference slices results with the limit: a fraction is truncated and a
 *  number past what a bigint holds returns every match. A negative limit throws. */
function resolveLimit(limit: number | undefined): number {
  if (limit === undefined) return 10;
  if (Number.isNaN(limit) || limit < 0) {
    throw new PostgresRangeError("invalid-integer", "limit must be a non-negative number.");
  }
  return limit >= Number.MAX_SAFE_INTEGER ? Infinity : Math.trunc(limit);
}
