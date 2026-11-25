// Append throughput of the PostgreSQL log. Run against a disposable server:
//   MIRK_POSTGRES_TEST_URL=postgres://… ../store/node_modules/.bin/tsx scripts/bench-log.ts
// It creates one schema, prints one line per case and drops the schema.

import { randomUUID } from "node:crypto";
import { Pool } from "pg";

import { PostgresAdapter } from "../src/postgres-adapter.js";

const connectionString = process.env.MIRK_POSTGRES_TEST_URL;
if (!connectionString) throw new Error("Set MIRK_POSTGRES_TEST_URL to a disposable PostgreSQL server.");

const schema = `mirk_bench_${randomUUID().replaceAll("-", "")}`;
const pool = new Pool({ connectionString, max: 40 });
const adapter = await PostgresAdapter.open({ pool, schema });

interface Result {
  perSecond: number;
  p50: number;
  p99: number;
}

/** Run `total` operations over `workers` concurrent loops and time each one. */
async function run(workers: number, total: number, op: (worker: number, i: number) => Promise<unknown>): Promise<Result> {
  const latencies: number[] = [];
  let issued = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: workers }, async (_, worker) => {
      for (;;) {
        const i = issued++;
        if (i >= total) return;
        const begin = performance.now();
        await op(worker, i);
        latencies.push(performance.now() - begin);
      }
    }),
  );
  const seconds = (performance.now() - started) / 1000;
  latencies.sort((a, b) => a - b);
  return {
    perSecond: Math.round(total / seconds),
    p50: Number(latencies[Math.floor(latencies.length * 0.5)]!.toFixed(2)),
    p99: Number(latencies[Math.floor(latencies.length * 0.99)]!.toFixed(2)),
  };
}

const record = { event: "benchmark", payload: "x".repeat(100) };
const cases: [string, () => Promise<Result>][] = [
  ["one stream, 1 writer", () => run(1, 2000, () => adapter.log.append("one", record))],
  ["one stream, 8 writers", () => run(8, 4000, () => adapter.log.append("one8", record))],
  ["one stream, 32 writers", () => run(32, 4000, () => adapter.log.append("one32", record))],
  ["8 streams, 8 writers", () => run(8, 8000, (w) => adapter.log.append(`m8-${w}`, record))],
  ["32 streams, 32 writers", () => run(32, 16000, (w) => adapter.log.append(`m32-${w}`, record))],
  ["32 streams, 32 writers, each append in adapter.transaction (schema lock)", () =>
    run(32, 4000, (w) => adapter.transaction(() => adapter.log.append(`t32-${w}`, record)))],
  ["kv.set, 32 writers (schema lock)", () => run(32, 4000, (w, i) => adapter.kv.set(`k${w}-${i}`, record))],
  ["one stream, 100 appends per transaction, 1 writer (appends/s)", async () => {
    const batches = 40;
    const result = await run(1, batches, () =>
      adapter.transaction(async () => {
        for (let i = 0; i < 100; i += 1) await adapter.log.append("batch", record);
      }),
    );
    return { ...result, perSecond: result.perSecond * 100 };
  }],
];

console.log(`PostgreSQL ${(await pool.query("SHOW server_version")).rows[0].server_version}, record about 140 bytes`);
for (const [label, work] of cases) {
  const result = await work();
  console.log(`${label.padEnd(72)} ${String(result.perSecond).padStart(7)} appends/s  p50 ${result.p50} ms  p99 ${result.p99} ms`);
}

await adapter.close();
await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
await pool.end();
