import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { asyncLogContract } from "../../store/src/conformance/log-contract.js";
import { PostgresAdapter } from "./postgres-adapter.js";

const connectionString = process.env.MIRK_POSTGRES_TEST_URL;
const describePostgres = connectionString ? describe : describe.skip;

function freshSchema(): string {
  return `mirk_log_${randomUUID().replaceAll("-", "")}`;
}

async function dropSchema(schema: string): Promise<void> {
  const pool = new Pool({ connectionString });
  try {
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  } finally {
    await pool.end();
  }
}

if (connectionString) {
  asyncLogContract("PostgreSQL (several adapters, several pools, one schema)", {
    async open(writers) {
      const schema = freshSchema();
      const handles: PostgresAdapter[] = [];
      for (let writer = 0; writer < writers; writer += 1) {
        handles.push(await PostgresAdapter.open({ connectionString, schema, poolConfig: { max: 4 } }));
      }
      return {
        handles,
        async close() {
          await Promise.all(handles.map((handle) => handle.close()));
          await dropSchema(schema);
        },
      };
    },
  });
}

describePostgres("PostgresAdapter log storage", () => {
  const schemas: string[] = [];
  afterAll(async () => {
    for (const schema of schemas) await dropSchema(schema);
  });

  async function open(): Promise<{ adapter: PostgresAdapter; pool: Pool }> {
    const schema = freshSchema();
    schemas.push(schema);
    const pool = new Pool({ connectionString, max: 4 });
    const adapter = await PostgresAdapter.open({ pool, schema });
    return { adapter, pool };
  }

  it("leaves no log row behind a deleted stream, and no stream row without records", async () => {
    const { adapter, pool } = await open();
    try {
      const schema = schemas.at(-1)!;
      const appenders = Array.from({ length: 3 }, async (_, writer) => {
        for (let i = 0; i < 40; i += 1) await adapter.log.append("s", { writer, i });
      });
      const deleter = (async () => {
        for (let i = 0; i < 25; i += 1) {
          await adapter.log.deleteStream("s");
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
      })();
      await Promise.all([...appenders, deleter]);
      const orphans = await pool.query(
        `SELECT count(*)::int AS n FROM "${schema}".log l WHERE NOT EXISTS (SELECT 1 FROM "${schema}".log_streams s WHERE s.stream = l.stream)`,
      );
      expect(orphans.rows[0].n).toBe(0);
      const mismatched = await pool.query(
        `SELECT count(*)::int AS n FROM "${schema}".log_streams s
         WHERE s.last_sequence <> (SELECT count(*) FROM "${schema}".log l WHERE l.stream = s.stream)
            OR s.last_sequence <> (SELECT max(sequence) FROM "${schema}".log l WHERE l.stream = s.stream)`,
      );
      expect(mismatched.rows[0].n).toBe(0);
    } finally {
      await adapter.close();
      await pool.end();
    }
  });

  it("takes only the stream's row lock for an append to a stream that exists", async () => {
    const { adapter, pool } = await open();
    try {
      await adapter.log.append("a", 1);
      await adapter.log.append("b", 1);
      const schema = schemas.at(-1)!;
      const holder = await pool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(`SELECT 1 FROM "${schema}".log_streams WHERE stream = 'a' FOR UPDATE`);
        // Stream "b" and a kv write do not wait for "a"; "a" does.
        expect(await adapter.log.append("b", 2)).toBe(2);
        await adapter.kv.set("k", 1);
        let settled = false;
        const blocked = adapter.log.append("a", 2).then((sequence) => {
          settled = true;
          return sequence;
        });
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(settled).toBe(false);
        await holder.query("COMMIT");
        expect(await blocked).toBe(2);
      } finally {
        holder.release();
      }
    } finally {
      await adapter.close();
      await pool.end();
    }
  });

  it("refuses stream names PostgreSQL text cannot hold", async () => {
    const { adapter, pool } = await open();
    try {
      await expect(adapter.log.append("a\u0000b", 1)).rejects.toMatchObject({ code: "invalid-stream" });
      await expect(adapter.log.append("a\ud800b", 1)).rejects.toMatchObject({ code: "invalid-stream" });
      expect(await adapter.log.append("流 / 🔥", 1)).toBe(1);
      expect(await adapter.log.lastSequence("流 / 🔥")).toBe(1);
    } finally {
      await adapter.close();
      await pool.end();
    }
  });

  it("reopens a schema and continues its streams", async () => {
    const { adapter, pool } = await open();
    const schema = schemas.at(-1)!;
    try {
      await adapter.log.append("s", "one");
      await adapter.close();
      const again = await PostgresAdapter.open({ pool, schema });
      try {
        expect(await again.log.append("s", "two")).toBe(2);
        expect(await again.log.lastCursor("s")).toEqual({ generation: 1, sequence: 2 });
      } finally {
        await again.close();
      }
    } finally {
      await pool.end();
    }
  });
});
