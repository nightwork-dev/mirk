import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { compareExpect } from "../../../store/src/conformance/compare.js";
import { executeStep, namespacedStoreApi, scenarioStoreSetup, targetKindFor } from "../../../store/src/conformance/runner.js";
import { namespaceAsyncStore } from "../../../store/src/namespace.js";
import type { Scenario } from "../../../store/src/conformance/format.js";
import { asyncLogApi } from "../../../store/src/conformance/async-log-target.js";
import { recordHistoryApi } from "../../../store/src/conformance/record-history-target.js";
import {
  dropTables,
  fileTarget,
  runPrefix,
  sqldBinary,
  sqldTarget,
  startSqld,
  tursoConnection,
  tursoTarget,
  type Sqld,
  type Target,
} from "./targets.js";

const corpusRoot = fileURLToPath(new URL("../../../../conformance/store/", import.meta.url));
const logCorpusRoot = fileURLToPath(new URL("../../../../conformance/log/", import.meta.url));

function scenarioPaths(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return scenarioPaths(path);
      return entry.name.endsWith(".json") ? [path] : [];
    })
    .sort();
}

function loadScenarios(root: string): (Scenario & { file: string })[] {
  return scenarioPaths(root).map(
    (path) => ({ file: relative(root, path), ...JSON.parse(readFileSync(path, "utf8")) }) as Scenario & { file: string },
  );
}

const scenarios = loadScenarios(corpusRoot);
const logScenarios = loadScenarios(logCorpusRoot);

const METHODS = [
  "get", "set", "has", "delete", "keys",
  "list", "listWhereIn", "ensureIndex", "getById", "put", "remove", "count",
  "getVersioned", "mutateAtomically", "pruneExpiredReceipts",
] as const;

// Every skip names the scenario and the README difference it reflects. A
// scenario that neither runs green nor matches an entry fails.
const REMOTE_SKIPS = new Map<string, string>([
  ["store/atomic/reject-operation-limit-exceeded", "a server uses the portable maxOperations of 128, not the in-process 4096"],
]);

function replay(target: Target): void {
  it("reads the whole store corpus", () => {
    expect(scenarios.length).toBeGreaterThan(100);
  });

  for (const scenario of scenarios) {
    const skip = target.remote ? REMOTE_SKIPS.get(scenario.id) : undefined;
    if (skip) {
      it.skip(`${scenario.id} [skip: ${skip}]`, () => {});
      continue;
    }
    it(scenario.id, async () => {
      expect(targetKindFor(scenario.ports)).toBe("store");
      const database = await target.fresh();
      try {
        const setup = scenarioStoreSetup(scenario);
        const adapter = await database.open({ versionIdentity: "conformance", ...setup.options });
        const view = (namespace: string | undefined) => {
          const store = (namespace === undefined ? adapter.kv : namespaceAsyncStore(adapter.kv, namespace)) as unknown as Record<string, (...args: unknown[]) => unknown>;
          return Object.fromEntries(METHODS.filter((name) => typeof store[name] === "function").map((name) => [name, store[name]!.bind(store)]));
        };
        const api = { ...namespacedStoreApi(setup, view), ...setup.api };
        for (const [index, step] of scenario.steps.entries()) {
          const outcome = await executeStep({ kind: "store", api }, step);
          if (step.expect === undefined) {
            expect(outcome.ok, `${scenario.id} step ${index} (${step.op}) threw ${outcome.ok ? "" : outcome.message}`).toBe(true);
            continue;
          }
          const diff = compareExpect(step.expect, outcome);
          expect(diff, `${scenario.id} step ${index} (${step.op}): ${diff}`).toBeNull();
        }
      } finally {
        await database.dispose();
      }
    });
  }
}

function replayLog(target: Target): void {
  it("reads the whole log corpus", () => {
    expect(logScenarios.length).toBeGreaterThan(10);
  });

  for (const scenario of logScenarios) {
    it(scenario.id, async () => {
      expect(targetKindFor(scenario.ports)).toBe("log");
      const database = await target.fresh();
      try {
        const adapter = await database.open({ versionIdentity: "conformance" });
        const api = { ...asyncLogApi(adapter.log, adapter), ...recordHistoryApi(adapter.kv, adapter.log, adapter) };
        for (const [index, step] of scenario.steps.entries()) {
          const outcome = await executeStep({ kind: "log", api }, step);
          if (step.expect === undefined) {
            expect(outcome.ok, `${scenario.id} step ${index} (${step.op}) threw ${outcome.ok ? "" : outcome.message}`).toBe(true);
            continue;
          }
          const diff = compareExpect(step.expect, outcome);
          expect(diff, `${scenario.id} step ${index} (${step.op}): ${diff}`).toBeNull();
        }
      } finally {
        await database.dispose();
      }
    });
  }
}

describe("libSQL file: replays the store conformance corpus", { timeout: 30_000 }, () => replay(fileTarget()));
describe("libSQL file: replays the log conformance corpus", { timeout: 30_000 }, () => replayLog(fileTarget()));

describe.runIf(sqldBinary)("libSQL sqld replays the store conformance corpus", { timeout: 60_000 }, () => {
  let server: Sqld;
  beforeAll(async () => {
    server = await startSqld(sqldBinary!);
  });
  afterAll(async () => {
    await server?.stop();
  });
  replay(sqldTarget(() => server));
  replayLog(sqldTarget(() => server));
});

describe.runIf(tursoConnection)("libSQL Turso replays the store conformance corpus", { timeout: 120_000 }, () => {
  afterAll(async () => {
    await dropTables(tursoConnection!, runPrefix);
  });
  replay(tursoTarget());
  replayLog(tursoTarget());
});
