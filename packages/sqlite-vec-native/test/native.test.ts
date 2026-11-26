import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { NativeCompanionUnavailableError, getLoadablePath } from "../dist/index.js";

function loadablePath(): string {
  try {
    return getLoadablePath();
  } catch (error) {
    if (error instanceof NativeCompanionUnavailableError) {
      throw new Error(`@mirk/sqlite-vec-native is unavailable on ${process.platform}/${process.arch}: ${error.message}`, { cause: error });
    }
    throw error;
  }
}

describe("@mirk/sqlite-vec-native", () => {
  it("resolves the loadable path to a file that exists", () => {
    const path = loadablePath();
    expect(existsSync(path)).toBe(true);
    expect(path).toMatch(/vec0\.(dylib|so|dll)$/);
  });

  it("loads into a real SQLite connection and ranks vectors by cosine similarity", () => {
    const db = new Database(":memory:");
    try {
      db.loadExtension(loadablePath());
      const info = db.prepare("SELECT vec_version() version").get() as { version: string };
      expect(info.version).toBe("v0.1.6");

      db.exec("CREATE TABLE vectors (id TEXT PRIMARY KEY, vec BLOB NOT NULL)");
      const insert = db.prepare("INSERT INTO vectors (id, vec) VALUES (?, vec_f32(?))");
      insert.run("same", "[1,0,0]");
      insert.run("near", "[0.9,0.1,0]");
      insert.run("far", "[0.2,0.9,0]");
      insert.run("opposite", "[-1,0,0]");

      const rows = db
        .prepare("SELECT id, vec_cosine_similarity_f64(vec, vec_f32(?)) AS score FROM vectors ORDER BY score DESC")
        .all("[1,0,0]") as { id: string; score: number }[];

      expect(rows.map((row) => row.id)).toEqual(["same", "near", "far", "opposite"]);
      expect(rows[0]?.score).toBe(1);
      expect(rows[3]?.score).toBe(-1);
    } finally {
      db.close();
    }
  });
});
