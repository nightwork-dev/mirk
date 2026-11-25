import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { NodeSqliteAdapter } from "@mirk/store/node-sqlite";
import { LibsqlAdapter } from "../libsql-adapter.js";

describe("the libSQL log and the SQLite log share one file", () => {
  it("continue each other's streams, generations and cursors", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mirk-libsql-log-"));
    const path = join(directory, "store.db");
    try {
      const sqlite = new NodeSqliteAdapter({ path });
      sqlite.log.append("s", { by: "sqlite", n: 1 });
      sqlite.log.append("s", { by: "sqlite", n: 2 });
      const cursor = sqlite.log.lastCursor("s");
      expect(cursor).toEqual({ generation: 1, sequence: 2 });
      sqlite.close();

      const libsql = await LibsqlAdapter.open({ url: `file:${path}` });
      try {
        expect(await libsql.log.lastCursor("s")).toEqual(cursor);
        expect(await libsql.log.append("s", { by: "libsql", n: 3 })).toBe(3);
        expect(await libsql.log.append("t", { by: "libsql", n: 1 })).toBe(1);
        const entries = await libsql.log.list("s", { after: cursor! });
        expect(entries).toEqual([{ generation: 1, sequence: 3, record: { by: "libsql", n: 3 } }]);
      } finally {
        libsql.close();
      }

      const again = new NodeSqliteAdapter({ path });
      try {
        expect(again.log.list("s").map((entry) => entry.record)).toEqual([
          { by: "sqlite", n: 1 },
          { by: "sqlite", n: 2 },
          { by: "libsql", n: 3 },
        ]);
        expect(again.log.lastCursor("t")).toEqual({ generation: 2, sequence: 1 });
        expect(again.log.append("s", { by: "sqlite", n: 4 })).toBe(4);
      } finally {
        again.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
