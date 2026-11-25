import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { InMemorySearchStore, type SearchDocument } from "@mirk/store/search";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PostgresAdapter, PostgresRangeError, PostgresValueError } from "./postgres-adapter.js";
import { PostgresSearch, PostgresSearchError } from "./search.js";

const connectionString = process.env.MIRK_POSTGRES_TEST_URL;
const describePostgres = connectionString ? describe : describe.skip;

// Contract scenarios (matching, order, weights, filters) replay in
// search-conformance.test.ts. These tests cover what the corpus cannot: score
// values against the reference, random corpora, transactions, statistics, and
// input made to break the query.

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

describePostgres("PostgresSearch", () => {
  const schemas: string[] = [];
  let pool: Pool;

  beforeAll(() => {
    pool = new Pool({ connectionString, max: 6 });
  });
  afterAll(async () => {
    for (const schema of schemas) await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
  });

  async function open(): Promise<{ adapter: PostgresAdapter; search: PostgresSearch; schema: string }> {
    const schema = `mirk_search_${randomUUID().replaceAll("-", "")}`;
    schemas.push(schema);
    const adapter = await PostgresAdapter.open({ pool, schema });
    return { adapter, search: await PostgresSearch.open(adapter), schema };
  }

  it("scores the same bm25 values as the in-memory reference", async () => {
    const { search } = await open();
    const memory = new InMemorySearchStore();
    const docs: SearchDocument[] = [
      { id: "a", fields: { title: "matcha tea", body: "green matcha powder for the tea ceremony" } },
      { id: "b", fields: { title: "coffee", body: "matcha is not coffee but matcha matcha" } },
      { id: "c", fields: { title: "other", body: "nothing relevant here at all" } },
      { id: "d", fields: { title: "tea", body: "tea tea tea" } },
    ];
    await search.indexMany("docs", docs);
    memory.indexMany("docs", docs);
    for (const [query, fieldWeights] of [
      ["matcha", undefined],
      ["matcha tea", { title: 4, body: 1 }],
      ["tea tea coffee", { title: 0.5, body: 3 }],
    ] as const) {
      const got = await search.search("docs", query, { fieldWeights });
      const want = memory.search("docs", query, { fieldWeights });
      expect(got.map((r) => r.id)).toEqual(want.map((r) => r.id));
      for (const [i, row] of got.entries()) expect(row.score).toBeCloseTo(want[i]!.score, 9);
    }
  });

  it("matches the reference over random corpora, edits and queries", async () => {
    const { search } = await open();
    const memory = new InMemorySearchStore();
    const random = seeded(7);
    const vocabulary = ["alpha", "beta", "gamma", "delta", "épsilon", "zeta", "eta", "theta", "x1", "日本語", "iota"];
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
    const sentence = (): string =>
      Array.from({ length: Math.floor(random() * 14) }, () => pick(vocabulary)).join(random() < 0.3 ? ", " : " ");
    const types = ["cat", "dog", "bird"];
    let checked = 0;
    for (let round = 0; round < 40; round++) {
      const batch: SearchDocument[] = Array.from({ length: 1 + Math.floor(random() * 12) }, () => ({
        id: `doc-${Math.floor(random() * 40)}`,
        fields: { body: sentence(), title: sentence(), tags: sentence() },
        meta: { type: pick(types), n: Math.floor(random() * 3) },
      }));
      await search.indexMany("docs", batch);
      memory.indexMany("docs", batch);
      if (random() < 0.4) {
        const id = `doc-${Math.floor(random() * 40)}`;
        expect(await search.remove("docs", id)).toBe(memory.remove("docs", id));
      }
      for (let q = 0; q < 6; q++) {
        const query = Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(vocabulary)).join(" ");
        const opts = {
          limit: pick([1, 3, 10, 100]),
          fieldWeights: random() < 0.5 ? { title: random() * 5, body: random() * 3, tags: pick([0, 1, 2]) } : undefined,
          filter: random() < 0.4 ? { where: { type: pick(types) } } : undefined,
        };
        const got = await search.search("docs", query, opts);
        const want = memory.search("docs", query, opts);
        expect(got.map((r) => r.id), `round ${round} query ${query} ${JSON.stringify(opts)}`).toEqual(want.map((r) => r.id));
        for (const [i, row] of got.entries()) {
          expect(row.score).toBeCloseTo(want[i]!.score, 8);
          expect(row.meta).toEqual(want[i]!.meta);
        }
        checked += got.length;
      }
    }
    expect(checked).toBeGreaterThan(200);
  });

  it("keeps collection statistics equal to the stored documents after edits and removals", async () => {
    const { search, schema } = await open();
    await search.indexMany("docs", [
      { id: "a", text: "one two three" },
      { id: "b", text: "four five" },
      { id: "a", text: "replaced" },
    ]);
    await search.index("docs", { id: "b", text: "six seven eight nine" });
    await search.remove("docs", "a");
    await search.remove("docs", "missing");
    const { rows } = await pool.query(
      `SELECT c.doc_count::int AS count, c.total_length::int AS length,
              (SELECT count(*)::int FROM "${schema}".search_docs WHERE collection = 'docs') AS real_count,
              (SELECT sum(doc_length)::int FROM "${schema}".search_docs WHERE collection = 'docs') AS real_length
       FROM "${schema}".search_collections c WHERE collection = 'docs'`,
    );
    expect(rows[0]).toEqual({ count: 1, length: 4, real_count: 1, real_length: 4 });
  });

  it("indexes with a record write in one transaction, and rolls both back together", async () => {
    const { adapter, search } = await open();
    await adapter.transaction(async () => {
      await adapter.kv.put("notes", { id: "n1", title: "Invoice" });
      await search.index("notes", { id: "n1", text: "invoice october" });
    });
    expect((await search.search("notes", "invoice")).map((r) => r.id)).toEqual(["n1"]);

    await expect(
      adapter.transaction(async () => {
        await adapter.kv.put("notes", { id: "n2", title: "Venue" });
        await search.index("notes", { id: "n2", text: "venue booking" });
        expect((await search.search("notes", "venue")).map((r) => r.id)).toEqual(["n2"]);
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect(await search.search("notes", "venue")).toEqual([]);
    expect(await adapter.kv.getById("notes", "n2")).toBeNull();
    // Statistics rolled back with the documents.
    expect((await search.search("notes", "invoice"))[0]!.score).toBeGreaterThan(0);
  });

  it("a failed index inside a transaction undoes only that call", async () => {
    const { adapter, search } = await open();
    await adapter.transaction(async () => {
      await search.index("docs", { id: "a", fields: { title: "x", body: "y" } });
      await expect(search.index("docs", { id: "b", fields: { title: "x", other: "y" } })).rejects.toThrow();
      await search.index("docs", { id: "c", fields: { title: "x", body: "y" } });
    });
    expect((await search.search("docs", "x")).map((r) => r.id)).toEqual(["a", "c"]);
  });

  it("two adapters writing one collection at once keep the statistics true", async () => {
    const { schema, search: first } = await open();
    const secondAdapter = await PostgresAdapter.open({ pool, schema });
    const second = await PostgresSearch.open(secondAdapter);
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? first : second).index("docs", { id: `d${i % 7}`, text: `word ${i} filler` })),
    );
    const { rows } = await pool.query(
      `SELECT c.doc_count::int AS count, (SELECT count(*)::int FROM "${schema}".search_docs) AS real FROM "${schema}".search_collections c`,
    );
    expect(rows[0].count).toBe(rows[0].real);
    expect(rows[0].real).toBe(7);
  });

  it("survives close and reopen", async () => {
    const { adapter, schema } = await open();
    const first = await PostgresSearch.open(adapter);
    await first.index("docs", { id: "a", fields: { title: "Opal", body: "guide" }, meta: { k: 1 } });
    const again = await PostgresSearch.open(await PostgresAdapter.open({ pool, schema }));
    expect(await again.search("docs", "opal", { fieldWeights: { title: 2 } })).toMatchObject([{ id: "a", meta: { k: 1 } }]);
    await expect(again.index("docs", { id: "b", text: "plain" })).rejects.toThrow(/initialized with fields/);
  });

  describe("hostile input", () => {
    const hostile = [
      "'", "''", "'; DROP TABLE x; --", "\\", "\\'", "a:*", "a:*b", "!a", "a & b", "a | b", "a <-> b", "a <2> b", "(", ")", "((a)", "a))",
      "'a' & !'b'", "a:A", "a:AB", ":*", "*", "&", "|", "!", "<->", "\u0000", "a\u0000b", "\ud800", "\udfff", "\u{1F600}", "%", "_",
      "' || (select 1) || '", "$1", "${x}", "\n\t", "a'b", "a\"b", "SELECT * FROM mirk.kv", "x".repeat(5000), "é".repeat(3000),
    ];

    it("never reaches tsquery syntax: every string is ordinary words", async () => {
      const { search } = await open();
      await search.indexMany("docs", [
        { id: "a", text: "a b c select from kv drop table x" },
        { id: "emoji", text: "plain words" },
      ]);
      for (const query of hostile) {
        const rows = await search.search("docs", query);
        for (const row of rows) expect(["a", "emoji"]).toContain(row.id);
      }
      // Operators are words, and only words, so they match by their letters.
      expect((await search.search("docs", "a & !zzz")).map((r) => r.id)).toEqual(["a"]);
      expect((await search.search("docs", "a:*")).map((r) => r.id)).toEqual(["a"]);
      // "drop" and "table" are words in document a, and nothing more.
      expect((await search.search("docs", "'; DROP TABLE search_docs; --")).map((r) => r.id)).toEqual(["a"]);
      expect(await search.search("docs", "!!! ??? ...")).toEqual([]);
      // The tables are still there.
      expect((await search.search("docs", "plain")).map((r) => r.id)).toEqual(["emoji"]);
    });

    it("accepts hostile document text, field names, ids and collection names", async () => {
      const { search } = await open();
      const name = "'; DROP TABLE x; -- \"quoted\" \\ back";
      await search.index(name, { id: "'; --", fields: { [name]: "it's a 'quoted' \\ text: with & ops | ! <-> (x)", "plain": "ok" } });
      expect((await search.search(name, "quoted", { fieldWeights: { [name]: 2 } })).map((r) => r.id)).toEqual(["'; --"]);
    });

    it("handles a huge query and a huge document without failing", async () => {
      const { search } = await open();
      await search.index("docs", { id: "big", text: Array.from({ length: 30000 }, (_, i) => `w${i % 3000}`).join(" ") });
      await search.index("docs", { id: "long-token", text: "z".repeat(10000) });
      expect((await search.search("docs", "w5 " + Array.from({ length: 5000 }, (_, i) => `q${i}`).join(" "))).map((r) => r.id)).toEqual(["big"]);
      expect((await search.search("docs", "z".repeat(10000))).map((r) => r.id)).toEqual(["long-token"]);
    });
  });

  it("rejects what the reference rejects, before touching the database", async () => {
    const { search } = await open();
    await expect(search.index("docs", { id: "a" } as never)).rejects.toThrow();
    await expect(search.search("none", "x", { fieldWeights: { text: -1 } })).rejects.toThrow();
    await expect(search.search("none", "x", { limit: -1 })).rejects.toThrow();
    expect(await search.search("none", "x", { limit: 0 })).toEqual([]);
  });

  describe("review findings", () => {
    it("answers a query of two megabytes instead of exceeding the tsquery limit", async () => {
      const { search } = await open();
      await search.index("docs", { id: "doc", text: "needle haystack" });
      // Distinct CJK extension B letters, 500 per term: 1024 terms of 2000 bytes each.
      const huge = "needle " + Array.from({ length: 1024 }, (_, i) => String.fromCodePoint(0x20000 + i).repeat(500)).join(" ");
      expect(Buffer.byteLength(huge)).toBeGreaterThan(2_000_000);
      expect((await search.search("docs", huge)).map((r) => r.id)).toEqual(["doc"]);
    });

    it("treats a huge, fractional or unbounded limit as the reference does", async () => {
      const { search } = await open();
      await search.indexMany("docs", ["a", "b", "c"].map((id) => ({ id, text: "same" })));
      for (const limit of [1e21, 1e300, Number.MAX_SAFE_INTEGER, Infinity]) {
        expect((await search.search("docs", "same", { limit })).map((r) => r.id)).toEqual(["a", "b", "c"]);
      }
      expect((await search.search("docs", "same", { limit: 2.9 })).map((r) => r.id)).toEqual(["a", "b"]);
      await expect(search.search("docs", "same", { limit: -1 })).rejects.toBeInstanceOf(PostgresRangeError);
      await expect(search.search("docs", "same", { limit: Number.NaN })).rejects.toBeInstanceOf(PostgresRangeError);
    });

    it("fails loudly when another relation holds the index name", async () => {
      const schema = `mirk_search_${randomUUID().replaceAll("-", "")}`;
      schemas.push(schema);
      const adapter = await PostgresAdapter.open({ pool, schema });
      await pool.query(`CREATE TABLE "${schema}".search_docs_vector_gin (x int)`);
      await expect(PostgresSearch.open(adapter)).rejects.toMatchObject({ name: "PostgresSearchError", code: "index-missing" });
    });

    it("creates a GIN index on the documents table", async () => {
      const { schema } = await open();
      const { rows } = await pool.query(`SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = 'search_docs' AND indexdef LIKE '%USING gin%'`, [schema]);
      expect(rows).toHaveLength(1);
    });

    it("refuses meta that JSON cannot carry with a typed error", async () => {
      const { search } = await open();
      await expect(search.index("docs", { id: "a", text: "x", meta: { n: 1n } })).rejects.toBeInstanceOf(PostgresValueError);
      const cycle: Record<string, unknown> = {};
      cycle.self = cycle;
      await expect(search.index("docs", { id: "a", text: "x", meta: cycle })).rejects.toBeInstanceOf(PostgresValueError);
      expect(await search.search("docs", "x")).toEqual([]);
    });

    it("marks the table layout and refuses a newer one", async () => {
      const { adapter, schema } = await open();
      const marker = await pool.query(`SELECT version FROM "${schema}".search_format`);
      expect(marker.rows).toEqual([{ version: 1 }]);
      await PostgresSearch.open(adapter); // a second open of the same layout is fine
      await pool.query(`UPDATE "${schema}".search_format SET version = 2`);
      const refused = PostgresSearch.open(adapter);
      await expect(refused).rejects.toBeInstanceOf(PostgresSearchError);
      await expect(refused).rejects.toMatchObject({ code: "unsupported-format" });
    });

    it("names what failed when handed something that is not an open adapter", async () => {
      await expect(PostgresSearch.open({} as unknown as PostgresAdapter)).rejects.toThrow(/second copy of the package/);
    });

    it("a mixed-field batch indexes nothing and leaves the statistics alone", async () => {
      const { search, schema } = await open();
      await expect(
        search.indexMany("c", [
          { id: "a", fields: { title: "x", body: "y" } },
          { id: "b", fields: { title: "x", other: "y" } },
        ]),
      ).rejects.toThrow(/initialized with fields/);
      expect(await search.search("c", "x")).toEqual([]);
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM "${schema}".search_collections`);
      expect(rows[0].n).toBe(0);
    });
  });
});
