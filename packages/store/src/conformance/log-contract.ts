// ─── Shared AsyncLogStore concurrency contract ──────────────────────────────
// Test tooling, not a package entry point. The JSON corpus replays one writer.
// These tests need several adapters, each with its own connection, appending to
// one database at once, because "no gaps among committed appends" is a claim
// about concurrent writers and rolled-back transactions.

import { describe, expect, it } from "vitest";

import type { AsyncLogStore } from "../log/types.js";
import type { AsyncStoreTransactions } from "../transaction-types.js";

export interface LogContractHandle extends AsyncStoreTransactions {
  readonly log: AsyncLogStore;
  readonly kv: {
    put(collection: string, item: { id: string; [field: string]: unknown }): Promise<unknown>;
    getById(collection: string, id: string): Promise<unknown>;
  };
}

export interface LogContractDatabase {
  /** `writers` adapter instances, each with its own connection, on one fresh
   *  database. */
  handles: LogContractHandle[];
  close(): Promise<void>;
}

export interface LogContractOptions {
  open(writers: number): Promise<LogContractDatabase>;
}

const ROLLBACK = new Error("roll back");

async function rolledBack(handle: LogContractHandle, work: () => Promise<unknown>): Promise<void> {
  try {
    await handle.transaction(async () => {
      await work();
      throw ROLLBACK;
    });
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  }
}

/** `n` entries numbered 1..n, as a gapless sequence must read. */
function gapless(n: number): number[] {
  return Array.from({ length: n }, (_, index) => index + 1);
}

export function asyncLogContract(name: string, options: LogContractOptions): void {
  async function withDatabase(
    writers: number,
    body: (handles: LogContractHandle[]) => Promise<void>,
  ): Promise<void> {
    const db = await options.open(writers);
    try {
      await body(db.handles);
    } finally {
      await db.close();
    }
  }

  describe(`${name}: appends from several connections`, () => {
    it("leave one gapless sequence, with each writer's own appends in order", async () => {
      await withDatabase(4, async (handles) => {
        const perWriter = 25;
        const returned = await Promise.all(
          handles.map(async (handle, writer) => {
            const mine: number[] = [];
            for (let i = 0; i < perWriter; i += 1) mine.push(await handle.log.append("s", { writer, i }));
            return mine;
          }),
        );
        const total = handles.length * perWriter;
        expect(returned.flat().sort((a, b) => a - b)).toEqual(gapless(total));
        for (const mine of returned) expect(mine).toEqual([...mine].sort((a, b) => a - b));
        const entries = await handles[0]!.log.list<{ writer: number; i: number }>("s");
        expect(entries.map((entry) => entry.sequence)).toEqual(gapless(total));
        expect(new Set(entries.map((entry) => entry.generation)).size).toBe(1);
        entries.forEach((entry) => {
          expect(returned[entry.record.writer]![entry.record.i]).toBe(entry.sequence);
        });
        expect(await handles[2]!.log.lastSequence("s")).toBe(total);
      });
    });

    it("stay gapless when a third of the appends roll back", async () => {
      await withDatabase(4, async (handles) => {
        const perWriter = 21;
        const committed = await Promise.all(
          handles.map(async (handle, writer) => {
            let kept = 0;
            for (let i = 0; i < perWriter; i += 1) {
              if (i % 3 === 0) {
                await rolledBack(handle, () => handle.log.append("s", { writer, i, rolledBack: true }));
              } else {
                await handle.log.append("s", { writer, i });
                kept += 1;
              }
            }
            return kept;
          }),
        );
        const total = committed.reduce((sum, kept) => sum + kept, 0);
        const entries = await handles[1]!.log.list<{ rolledBack?: boolean }>("s");
        expect(entries.map((entry) => entry.sequence)).toEqual(gapless(total));
        expect(entries.some((entry) => entry.record.rolledBack)).toBe(false);
      });
    });

    it("keep every stream gapless when writers share several streams", async () => {
      await withDatabase(4, async (handles) => {
        const streams = ["a", "b", "c", "d", "e"];
        const counts = new Map<string, number>();
        await Promise.all(
          handles.map(async (handle, writer) => {
            for (let i = 0; i < 30; i += 1) {
              const stream = streams[(writer + i * 3) % streams.length]!;
              counts.set(stream, (counts.get(stream) ?? 0) + 1);
              await handle.log.append(stream, { writer, i });
            }
          }),
        );
        for (const stream of streams) {
          const entries = await handles[0]!.log.list(stream);
          expect(entries.map((entry) => entry.sequence), stream).toEqual(gapless(counts.get(stream) ?? 0));
        }
        const generations = await Promise.all(streams.map(async (stream) => (await handles[0]!.log.lastCursor(stream))?.generation));
        expect(new Set(generations).size).toBe(streams.length);
      });
    });

    it("create a new stream once when every writer appends to it first", async () => {
      await withDatabase(8, async (handles) => {
        const returned = await Promise.all(handles.map((handle, writer) => handle.log.append("fresh", { writer })));
        expect([...returned].sort((a, b) => a - b)).toEqual(gapless(handles.length));
        const entries = await handles[0]!.log.list("fresh");
        expect(entries.map((entry) => entry.sequence)).toEqual(gapless(handles.length));
        expect(new Set(entries.map((entry) => entry.generation)).size).toBe(1);
        expect(entries[0]!.generation).toBe(1);
      });
    });

    it("commit a record, its history and a second stream together or not at all", async () => {
      await withDatabase(3, async (handles) => {
        await Promise.all(
          handles.map(async (handle, writer) => {
            for (let i = 0; i < 12; i += 1) {
              const work = async () => {
                await handle.kv.put("jobs", { id: `${writer}-${i}`, i });
                await handle.log.append("history", { writer, i });
                await handle.log.append(`job/${writer}`, { i });
              };
              if (i % 4 === 0) await rolledBack(handle, work);
              else await handle.transaction(work);
            }
          }),
        );
        const history = await handles[0]!.log.list("history");
        expect(history.map((entry) => entry.sequence)).toEqual(gapless(3 * 9));
        for (let writer = 0; writer < 3; writer += 1) {
          const own = await handles[1]!.log.list(`job/${writer}`);
          expect(own.map((entry) => entry.sequence)).toEqual(gapless(9));
          expect(await handles[2]!.kv.getById("jobs", `${writer}-0`)).toBeNull();
          expect(await handles[2]!.kv.getById("jobs", `${writer}-1`)).not.toBeNull();
        }
      });
    });

    it("finish without a deadlock when transactions, new streams, deletions and appends mix", async () => {
      await withDatabase(4, async (handles) => {
        const streams = ["a", "b", "c", "d", "e", "f"];
        await Promise.all(
          handles.map(async (handle, writer) => {
            let state = writer + 1;
            const next = (n: number): number => {
              state = (state * 1103515245 + 12345) % 2147483648;
              return state % n;
            };
            for (let i = 0; i < 60; i += 1) {
              const pick = () => streams[next(streams.length)]!;
              const kind = next(10);
              if (kind < 4) await handle.log.append(pick(), { writer, i });
              else if (kind < 7) {
                await handle.transaction(async () => {
                  await handle.log.append(pick(), { writer, i, a: true });
                  await handle.log.append(pick(), { writer, i, b: true });
                });
              } else if (kind < 8) await handle.log.deleteStream(pick());
              else if (kind < 9) await rolledBack(handle, async () => {
                await handle.log.append(pick(), { writer, i });
                await handle.log.deleteStream(pick());
              });
              else await handle.log.list(pick());
            }
          }),
        );
        for (const stream of streams) {
          const entries = await handles[0]!.log.list(stream);
          expect(entries.map((entry) => entry.sequence), stream).toEqual(gapless(entries.length));
          expect(await handles[1]!.log.lastSequence(stream), stream).toBe(entries.length);
        }
      });
    });

    it("stay coherent when one writer deletes the stream while others append", async () => {
      await withDatabase(4, async (handles) => {
        const [deleter, ...appenders] = handles as [LogContractHandle, ...LogContractHandle[]];
        let appending = appenders.length;
        await Promise.all([
          (async () => {
            while (appending > 0) {
              await deleter.log.deleteStream("s");
              await new Promise((resolve) => setTimeout(resolve, 1));
            }
          })(),
          ...appenders.map(async (handle, writer) => {
            try {
              for (let i = 0; i < 40; i += 1) await handle.log.append("s", { writer, i });
            } finally {
              appending -= 1;
            }
          }),
        ]);
        const entries = await deleter.log.list("s");
        expect(entries.map((entry) => entry.sequence)).toEqual(gapless(entries.length));
        expect(new Set(entries.map((entry) => entry.generation)).size).toBeLessThanOrEqual(1);
        expect(await deleter.log.lastSequence("s")).toBe(entries.length);
        expect(await deleter.log.append("s", "after")).toBe(entries.length + 1);
      });
    });
  });
}
