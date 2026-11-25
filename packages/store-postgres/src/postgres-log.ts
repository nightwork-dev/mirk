import type { QueryResult } from "pg";

import { AtomicMutationBackendError } from "@mirk/store/atomic";
import type { AsyncTransactionCoordinator } from "@mirk/store/transaction";
import type { AsyncLogStore, JsonCompatible, JsonValue, LogCursor, LogEntry, LogListOptions } from "@mirk/store/log";
import {
  assertGeneration,
  assertSequence,
  assertStream,
  encodeRecord,
  listBounds,
  LogInputError,
} from "@mirk/store/log";

const MAX_GENERATION = 9007199254740991;

/** How often an append to a stream that exists is tried again after PostgreSQL
 *  ends its statement with a lost race (see {@link isLostRace}). */
const LOST_RACE_RETRIES = 10;

/** `40001` serialization failure and `40P01` deadlock: PostgreSQL ended the
 *  statement, and nothing it did was kept. */
function isLostRace(error: unknown): boolean {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return code === "40001" || code === "40P01";
}

/** A lost race that retrying did not settle, as the retryable error the atomic
 *  path uses. */
function lostRaceError(error: unknown): AtomicMutationBackendError {
  const reason = error instanceof Error ? error.message : String(error);
  return new AtomicMutationBackendError(
    "serialization-failure",
    true,
    `PostgreSQL ended the log write after a lost race (${reason}). Nothing was written; retry it.`,
  );
}

async function ending<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isLostRace(error)) throw lostRaceError(error);
    throw error;
  }
}

interface Queryable {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<QueryResult<R>>;
}

/**
 * The append-only log over the adapter's pool and transactions.
 *
 * **Why a stream has no gaps.** Each stream has one row in `log_streams` that
 * holds its generation and its highest sequence. An append is one statement
 * that increments that counter and inserts the record with the number it
 * returns. The `UPDATE` takes the row's lock and holds it until the
 * transaction ends. A second append to the same stream waits, then reads the
 * counter the first one committed (PostgreSQL re-reads a row it waited for
 * under READ COMMITTED). A rolled-back append undoes both the counter and the
 * record, so its number goes to the next append. A sequence object would not:
 * `nextval` is not transactional and leaves a gap on rollback.
 *
 * **Creating or deleting a stream** also takes the adapter's schema lock, the
 * same advisory lock every kv write and transaction holds, before it touches a
 * stream row. Every operation that holds more than one lock takes the schema
 * lock first, and an append to an existing stream takes only its stream row,
 * so no two operations wait on each other in a cycle. Appends to different
 * existing streams never wait on each other.
 */
export class PostgresLogFacet implements AsyncLogStore {
  private readonly log: string;
  private readonly streams: string;
  private readonly generation: string;

  constructor(
    private readonly database: Queryable,
    private readonly transactions: AsyncTransactionCoordinator<unknown>,
    quotedSchema: string,
  ) {
    this.log = `${quotedSchema}.log`;
    this.streams = `${quotedSchema}.log_streams`;
    this.generation = `${quotedSchema}.log_generation`;
  }

  /** Create the tables. Runs inside the adapter's opening transaction. */
  async init(): Promise<void> {
    await this.database.query(`
      CREATE TABLE IF NOT EXISTS ${this.log} (
        stream TEXT NOT NULL,
        sequence BIGINT NOT NULL CHECK (sequence >= 1),
        record TEXT NOT NULL,
        PRIMARY KEY (stream, sequence)
      )
    `);
    await this.database.query(`
      CREATE TABLE IF NOT EXISTS ${this.streams} (
        stream TEXT PRIMARY KEY,
        generation BIGINT NOT NULL UNIQUE CHECK (generation >= 1 AND generation <= ${MAX_GENERATION}),
        last_sequence BIGINT NOT NULL CHECK (last_sequence >= 1)
      )
    `);
    await this.database.query(`
      CREATE TABLE IF NOT EXISTS ${this.generation} (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        value BIGINT NOT NULL CHECK (value >= 0 AND value <= ${MAX_GENERATION})
      )
    `);
    await this.database.query(`INSERT INTO ${this.generation} (id, value) VALUES (1, 0) ON CONFLICT (id) DO NOTHING`);
  }

  append(stream: string, record: JsonValue): Promise<number>;
  append<T>(stream: string, record: T & JsonCompatible<T>): Promise<number>;
  async append(stream: string, record: unknown): Promise<number> {
    assertStream(stream);
    const text = encodeRecord(record);
    return ending(() => this.appendOnce(stream, text));
  }

  private async appendOnce(stream: string, text: string): Promise<number> {
    // The one-statement append runs on a pooled connection with the session's
    // default isolation, which the adapter cannot choose for a statement that
    // is not in one of its own transactions. Under REPEATABLE READ or
    // SERIALIZABLE, PostgreSQL ends it with 40001 instead of letting it wait
    // for the row lock; it kept nothing, so try again on a new snapshot. Inside
    // an adapter transaction (which begins at READ COMMITTED) there is no retry:
    // a failed statement ends that transaction.
    const inTransaction = this.transactions.inTransaction();
    for (let attempt = 0; ; attempt += 1) {
      try {
        const existing = await this.appendToExisting(stream, text);
        if (existing !== undefined) return existing;
        break;
      } catch (error) {
        if (inTransaction || !isLostRace(error) || attempt >= LOST_RACE_RETRIES) throw error;
      }
    }
    return this.transactions.transaction(async () => {
      const raced = await this.appendToExisting(stream, text);
      if (raced !== undefined) return raced;
      const allocated = await this.database.query<{ value: string }>(
        `UPDATE ${this.generation} SET value = value + 1 WHERE id = 1 AND value < ${MAX_GENERATION} RETURNING value`,
      );
      if (allocated.rows.length === 0) throw new LogInputError("generation-exhausted", "log generation counter exhausted");
      await this.database.query(
        `INSERT INTO ${this.streams} (stream, generation, last_sequence) VALUES ($1, $2, 1)`,
        [stream, allocated.rows[0]!.value],
      );
      await this.database.query(`INSERT INTO ${this.log} (stream, sequence, record) VALUES ($1, 1, $2)`, [stream, text]);
      return 1;
    });
  }

  /** The one-statement append to a stream that exists, or undefined when it
   *  does not. */
  private async appendToExisting(stream: string, text: string): Promise<number | undefined> {
    const result = await this.database.query<{ sequence: string }>(
      `WITH bumped AS (
         UPDATE ${this.streams} SET last_sequence = last_sequence + 1 WHERE stream = $1 RETURNING last_sequence
       )
       INSERT INTO ${this.log} (stream, sequence, record)
       SELECT $1, last_sequence, $2 FROM bumped
       RETURNING sequence`,
      [stream, text],
    );
    return result.rows[0] === undefined ? undefined : Number(result.rows[0].sequence);
  }

  async get<T = JsonValue>(stream: string, sequence: number): Promise<LogEntry<T> | null> {
    assertStream(stream);
    assertSequence(sequence);
    const result = await this.database.query<{ generation: string; record: string }>(
      `SELECT s.generation, l.record FROM ${this.streams} s JOIN ${this.log} l ON l.stream = s.stream
       WHERE s.stream = $1 AND l.sequence = $2`,
      [stream, sequence],
    );
    const row = result.rows[0];
    return row ? { generation: Number(row.generation), sequence, record: JSON.parse(row.record) as T } : null;
  }

  async list<T = JsonValue>(stream: string, options?: LogListOptions): Promise<LogEntry<T>[]> {
    assertStream(stream);
    const { after, limit } = listBounds(options);
    const result = await this.database.query<{ generation: string | null; sequence: string | null; record: string | null }>(
      `SELECT s.generation, e.sequence, e.record
       FROM (SELECT 1) anchor
       LEFT JOIN ${this.streams} s ON s.stream = $1
       LEFT JOIN (SELECT sequence, record FROM ${this.log} WHERE stream = $1 AND sequence > $2 ORDER BY sequence LIMIT $3) e
         ON s.generation IS NOT NULL
       ORDER BY e.sequence`,
      [stream, after?.sequence ?? 0, limit ?? null],
    );
    const generation = result.rows[0]?.generation;
    assertGeneration(after, generation === null || generation === undefined ? undefined : Number(generation));
    return result.rows
      .filter((row) => row.sequence !== null)
      .map((row) => ({
        generation: Number(row.generation),
        sequence: Number(row.sequence),
        record: JSON.parse(row.record!) as T,
      }));
  }

  deleteStream(stream: string): Promise<boolean> {
    assertStream(stream);
    // The records are deleted in a second statement, after the stream row's
    // lock is held, so they include what an append that was waiting for that
    // lock committed before it.
    return ending(() =>
      this.transactions.transaction(async () => {
        const removed = await this.database.query(`DELETE FROM ${this.streams} WHERE stream = $1`, [stream]);
        await this.database.query(`DELETE FROM ${this.log} WHERE stream = $1`, [stream]);
        return (removed.rowCount ?? 0) > 0;
      }),
    );
  }

  async lastCursor(stream: string): Promise<LogCursor | null> {
    assertStream(stream);
    const result = await this.database.query<{ generation: string; last_sequence: string }>(
      `SELECT generation, last_sequence FROM ${this.streams} WHERE stream = $1`,
      [stream],
    );
    const row = result.rows[0];
    return row ? { generation: Number(row.generation), sequence: Number(row.last_sequence) } : null;
  }

  async lastSequence(stream: string): Promise<number> {
    return (await this.lastCursor(stream))?.sequence ?? 0;
  }
}
