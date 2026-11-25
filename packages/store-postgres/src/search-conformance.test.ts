import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { compareExpect } from "../../store/src/conformance/compare.js";
import { executeStep, targetKindFor } from "../../store/src/conformance/runner.js";
import type { Scenario } from "../../store/src/conformance/format.js";
import { PostgresAdapter } from "./postgres-adapter.js";
import { PostgresSearch } from "./search.js";

const connectionString = process.env.MIRK_POSTGRES_TEST_URL;
const describePostgres = connectionString ? describe : describe.skip;
const corpusRoot = fileURLToPath(new URL("../../../conformance/search/", import.meta.url));

const scenarios = readdirSync(corpusRoot)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => ({ file: relative(corpusRoot, join(corpusRoot, name)), ...JSON.parse(readFileSync(join(corpusRoot, name), "utf8")) }) as Scenario & { file: string });

describePostgres("PostgreSQL replays the search conformance corpus", () => {
  let pool: Pool;
  const schemas: string[] = [];

  beforeAll(() => {
    pool = new Pool({ connectionString, max: 4 });
  });
  afterAll(async () => {
    for (const schema of schemas) await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
  });

  it("reads the whole search corpus", () => {
    expect(scenarios.length).toBeGreaterThan(30);
  });

  for (const scenario of scenarios) {
    it(scenario.id, async () => {
      expect(targetKindFor(scenario.ports)).toBe("search");
      const schema = `mirk_search_conformance_${randomUUID().replaceAll("-", "")}`;
      schemas.push(schema);
      const adapter = await PostgresAdapter.open({ pool, schema });
      try {
        const search = await PostgresSearch.open(adapter);
        const api = Object.fromEntries(
          (["index", "indexMany", "remove", "search"] as const).map((name) => [
            name,
            (...args: unknown[]) => (search[name] as (...a: unknown[]) => unknown)(...args),
          ]),
        );
        for (const [index, step] of scenario.steps.entries()) {
          const outcome = await executeStep({ kind: "search", api }, step);
          if (step.expect === undefined) {
            expect(outcome.ok, `${scenario.id} step ${index} (${step.op}) threw ${outcome.ok ? "" : outcome.message}`).toBe(true);
            continue;
          }
          const diff = compareExpect(step.expect, outcome);
          expect(diff, `${scenario.id} step ${index} (${step.op}): ${diff}`).toBeNull();
        }
      } finally {
        await adapter.close();
      }
    });
  }
});
