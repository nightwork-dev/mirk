import type { AsyncLogStore, JsonCompatible, JsonValue, LogCursor, LogEntry, LogListOptions } from "@mirk/store/log";
import {
  assertGeneration,
  assertSequence,
  assertStream,
  encodeRecord,
  listBounds,
  LogInputError,
} from "@mirk/store/log";
import type { LibsqlDatabase } from "./libsql-database.js";
import type { TableNames } from "./libsql-registry.js";

const MAX_GENERATION = 9007199254740991;

/** The append-only log over the adapter's connection. It reads and writes the
 *  `_mirk_log*` tables `@mirk/store/sqlite` uses, so one database file serves
 *  either adapter. Every write runs in one of the adapter's write
 *  transactions, which hold the database's write lock: appends to one database
 *  run one at a time, so a stream's next sequence is its highest plus one, and
 *  a rolled-back append gives its sequence to the next. */
export class LibsqlLogFacet implements AsyncLogStore {
  constructor(
    private readonly db: LibsqlDatabase,
    private readonly names: TableNames,
  ) {}

  append(stream: string, record: JsonValue): Promise<number>;
  append<T>(stream: string, record: T & JsonCompatible<T>): Promise<number>;
  async append(stream: string, record: unknown): Promise<number> {
    assertStream(stream);
    const text = encodeRecord(record);
    const { log, logStreams, logGeneration } = this.names;
    return this.db.transactions.transaction(async () => {
      const live = await this.db.execute({ sql: `SELECT generation FROM ${logStreams} WHERE stream = ?`, args: [stream] });
      if (live.rows.length === 0) {
        const allocated = await this.db.execute({
          sql: `UPDATE ${logGeneration} SET value = value + 1 WHERE id = 1 AND value < ${MAX_GENERATION} RETURNING value`,
          args: [],
        });
        if (allocated.rows.length === 0) throw new LogInputError("generation-exhausted", "log generation counter exhausted");
        await this.db.execute({
          sql: `INSERT INTO ${logStreams} (stream, generation) VALUES (?, ?)`,
          args: [stream, Number(allocated.rows[0]!.value)],
        });
      }
      const row = await this.db.execute({
        sql: `INSERT INTO ${log} (stream, sequence, record)
          SELECT ?, COALESCE(MAX(sequence), 0) + 1, ? FROM ${log} WHERE stream = ? RETURNING sequence`,
        args: [stream, text, stream],
      });
      return Number(row.rows[0]!.sequence);
    });
  }

  async get<T = JsonValue>(stream: string, sequence: number): Promise<LogEntry<T> | null> {
    assertStream(stream);
    assertSequence(sequence);
    const { log, logStreams } = this.names;
    const rs = await this.db.execute({
      sql: `SELECT s.generation, l.record FROM ${logStreams} s JOIN ${log} l USING(stream)
        WHERE s.stream = ? AND l.sequence = ?`,
      args: [stream, sequence],
    });
    const row = rs.rows[0];
    return row ? { generation: Number(row.generation), sequence, record: JSON.parse(row.record as string) as T } : null;
  }

  async list<T = JsonValue>(stream: string, options?: LogListOptions): Promise<LogEntry<T>[]> {
    assertStream(stream);
    const { after, limit } = listBounds(options);
    const { log, logStreams } = this.names;
    const rs = await this.db.execute({
      sql: `SELECT s.generation, e.sequence, e.record
        FROM (SELECT 1) anchor
        LEFT JOIN ${logStreams} s ON s.stream = ?
        LEFT JOIN (SELECT sequence, record FROM ${log} WHERE stream = ? AND sequence > ? ORDER BY sequence LIMIT ?) e
          ON s.generation IS NOT NULL ORDER BY e.sequence`,
      args: [stream, stream, after?.sequence ?? 0, limit ?? -1],
    });
    const generation = rs.rows[0]?.generation;
    assertGeneration(after, generation === null || generation === undefined ? undefined : Number(generation));
    return rs.rows
      .filter((row) => row.sequence !== null)
      .map((row) => ({
        generation: Number(row.generation),
        sequence: Number(row.sequence),
        record: JSON.parse(row.record as string) as T,
      }));
  }

  deleteStream(stream: string): Promise<boolean> {
    assertStream(stream);
    const { log, logStreams } = this.names;
    return this.db.transactions.transaction(async () => {
      await this.db.execute({ sql: `DELETE FROM ${log} WHERE stream = ?`, args: [stream] });
      const rs = await this.db.execute({ sql: `DELETE FROM ${logStreams} WHERE stream = ?`, args: [stream] });
      return rs.rowsAffected > 0;
    });
  }

  async lastCursor(stream: string): Promise<LogCursor | null> {
    assertStream(stream);
    const { log, logStreams } = this.names;
    const rs = await this.db.execute({
      sql: `SELECT s.generation, MAX(l.sequence) AS sequence FROM ${logStreams} s
        JOIN ${log} l USING(stream) WHERE s.stream = ? GROUP BY s.generation`,
      args: [stream],
    });
    const row = rs.rows[0];
    return row ? { generation: Number(row.generation), sequence: Number(row.sequence) } : null;
  }

  async lastSequence(stream: string): Promise<number> {
    return (await this.lastCursor(stream))?.sequence ?? 0;
  }
}
