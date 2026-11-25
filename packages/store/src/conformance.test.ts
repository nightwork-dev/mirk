// ─── Conformance corpus replay ──────────────────────────────────────────────
// Replays every scenario in the language-neutral corpus at `conformance/`
// against every backend that implements its ports. The Python suite replays the
// same files; a behavior that is not in the corpus is not contractual.
//
// This file never authors an expectation. It reads the committed JSON and
// checks it with the same comparator the generator used. Regenerate with
// `pnpm conformance:gen`; `pnpm conformance:current` fails on drift.

import { afterAll, describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { compareExpect } from "./conformance/compare.js";
import type { Expect, Scenario, Step } from "./conformance/format.js";
import {
  backendCapabilities,
  openTarget,
  unsupportedCapabilities,
} from "./conformance/backends.js";
import {
  executeStep,
  backendsForPorts,
  targetKindFor,
  unsupportedPorts,
  type BackendName,
} from "./conformance/runner.js";
import { ajvValidatorFactory } from "./conformance/json-schema.js";
import type { JsonSchemaDocument } from "@mirk/fixtures";

/** The committed corpus, unless `MIRK_CONFORMANCE_DIR` points elsewhere. The
 *  override exists so a scenario author can replay a corpus generated into a
 *  scratch directory (`conformance:gen --out …`) without touching the shared
 *  one; it is the same convention the Python suite uses. An override is logged,
 *  because a green run against the wrong corpus proves nothing. */
const DEFAULT_CORPUS_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "conformance",
);
const CORPUS_DIR = process.env.MIRK_CONFORMANCE_DIR
  ? resolve(process.env.MIRK_CONFORMANCE_DIR)
  : DEFAULT_CORPUS_DIR;
if (CORPUS_DIR !== DEFAULT_CORPUS_DIR) {
  console.log(`conformance corpus overridden by MIRK_CONFORMANCE_DIR: ${CORPUS_DIR}`);
}
const BACKENDS: BackendName[] = ["memory", "sqlite", "node-sqlite", "markdown"];
/** Directories the generator owns. A directory that exists must carry at least
 *  one scenario AND have at least one of them executed by every backend. */
const KNOWN_DIRS = ["store", "vector", "search", "log", "graph", "artifact", "fixtures", "markdown", "coordination", "queue", "memory-transaction"] as const;

function jsonFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsonFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".json")) out.push(full);
  }
  return out.sort();
}

/** Structural validation of a scenario file: the required keys, the step shape,
 *  and exactly one recognized `expect` form. A hand check rather than a schema
 *  validator dependency — `conformance/scenario.schema.json` is the document the
 *  Python runner validates against. */
function structuralProblem(value: unknown): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return "scenario must be a JSON object";
  }
  const record = value as Record<string, unknown>;
  for (const key of ["id", "title"]) {
    if (typeof record[key] !== "string" || (record[key] as string).length === 0) {
      return `"${key}" must be a non-empty string`;
    }
  }
  for (const key of ["ports", "capabilities"]) {
    const list = record[key];
    if (!Array.isArray(list) || !list.every((entry) => typeof entry === "string")) {
      return `"${key}" must be an array of strings`;
    }
  }
  if (!Array.isArray(record.ports) || record.ports.length === 0) {
    return '"ports" must name at least one port';
  }
  for (const key of Object.keys(record)) {
    if (!["id", "title", "ports", "capabilities", "store", "steps"].includes(key)) {
      return `unexpected top-level key "${key}"`;
    }
  }
  if (record.store !== undefined) {
    const store = record.store as Record<string, unknown> | null;
    if (store === null || typeof store !== "object" || Array.isArray(store)) {
      return '"store" must be an object';
    }
    const keys = Object.keys(store);
    if (keys.length === 0 || keys.some((key) => !["receiptRetentionMs", "namespace", "otherNamespace"].includes(key))) {
      return '"store" must hold only "receiptRetentionMs", "namespace" and "otherNamespace", at least one';
    }
    if (
      "receiptRetentionMs" in store &&
      (!Number.isSafeInteger(store.receiptRetentionMs) || (store.receiptRetentionMs as number) < 1)
    ) {
      return '"store.receiptRetentionMs" must be a positive integer';
    }
    if ("namespace" in store && (typeof store.namespace !== "string" || store.namespace.length === 0)) {
      return '"store.namespace" must be a non-empty string';
    }
    if ("otherNamespace" in store && (typeof store.otherNamespace !== "string" || store.otherNamespace.length === 0 || !("namespace" in store))) {
      return '"store.otherNamespace" must be a non-empty string and needs "store.namespace"';
    }
  }
  const steps = record.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    return '"steps" must be a non-empty array';
  }
  // The load-side half of the generator's refusal: a corpus file made only of
  // setup steps replays green while checking nothing.
  if (
    !steps.some(
      (raw) => raw !== null && typeof raw === "object" && !Array.isArray(raw) &&
        (raw as Record<string, unknown>).expect !== undefined,
    )
  ) {
    return `scenario ${String(record.id)} asserts nothing: at least one step needs an "expect"`;
  }
  for (const [index, raw] of steps.entries()) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return `step ${index} must be an object`;
    }
    const step = raw as Record<string, unknown>;
    if (typeof step.op !== "string" || step.op.length === 0) {
      return `step ${index} needs a non-empty "op"`;
    }
    if (!Array.isArray(step.args)) return `step ${index} needs an "args" array`;
    for (const key of Object.keys(step)) {
      if (!["op", "args", "expect"].includes(key)) {
        return `step ${index} has unexpected key "${key}"`;
      }
    }
    if (step.expect === undefined) continue;
    const problem = expectProblem(step.expect);
    if (problem) return `step ${index} expect: ${problem}`;
  }
  return null;
}

function expectProblem(value: unknown): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return "must be an object";
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const joined = keys.join(",");
  if (joined === "value") return null;
  if (joined === "ids") {
    return Array.isArray(record.ids) && record.ids.every((id) => typeof id === "string")
      ? null
      : '"ids" must be an array of strings';
  }
  if (joined === "throws") {
    return typeof record.throws === "string" ? null : '"throws" must be a string';
  }
  if (joined === "invalidPaths") {
    return Array.isArray(record.invalidPaths)
      && record.invalidPaths.every((path) => typeof path === "string")
      ? null
      : '"invalidPaths" must be an array of strings';
  }
  if (keys.includes("values")) {
    const allowed = ["approxFields", "ignoreFields", "tol", "values"];
    const unexpected = keys.filter((key) => !allowed.includes(key));
    if (unexpected.length > 0) return `unexpected key(s) {${unexpected.join(",")}} on a values expect`;
    if (!Array.isArray(record.values)) return '"values" must be an array';
    for (const key of ["approxFields", "ignoreFields"]) {
      if (record[key] === undefined) continue;
      const list = record[key];
      if (!Array.isArray(list) || list.length === 0 || !list.every((f) => typeof f === "string")) {
        return `"${key}" must be a non-empty array of strings`;
      }
    }
    if (record.tol !== undefined && (typeof record.tol !== "number" || !(record.tol > 0))) {
      return '"tol" must be a positive number';
    }
    return null;
  }
  return `unrecognized form with keys {${joined}}`;
}

const files = (existsSync(CORPUS_DIR) ? jsonFiles(CORPUS_DIR) : []).filter(
  (file) => relative(CORPUS_DIR, file) !== "scenario.schema.json",
);

const scenarios = files.map((file) => ({
  file,
  relativePath: relative(CORPUS_DIR, file).split(sep).join("/"),
  scenario: JSON.parse(readFileSync(file, "utf8")) as Scenario,
}));

/** backend → corpus directory → number of scenarios actually executed. */
const executed: Record<string, Record<string, number>> = {};
let totalExecuted = 0;

describe("conformance corpus", () => {
  it("found scenario files", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it("every file is structurally a scenario and its id matches its path", () => {
    for (const { relativePath, scenario } of scenarios) {
      const problem = structuralProblem(scenario);
      expect(problem, `${relativePath}: ${problem}`).toBeNull();
      expect(`${scenario.id}.json`, `${relativePath}: id does not match path`).toBe(relativePath);
    }
  });

  it("reports the capabilities each backend has", () => {
    const declared = new Set(scenarios.flatMap(({ scenario }) => scenario.capabilities ?? []));
    for (const backend of BACKENDS) {
      const have = backendCapabilities(backend);
      console.log(`conformance capabilities: ${backend} -> ${have.join(", ") || "(none)"}`);
      if (backend === "markdown") expect(have).toEqual([]);
      else expect(have.length, `${backend} reports no capabilities`).toBeGreaterThan(0);
    }
    // The gate is only meaningful if something in the corpus goes through it.
    expect(
      [...declared].length,
      "no corpus scenario declares a capability, so the capability gate is untested",
    ).toBeGreaterThan(0);
  });

  it("carries the store scenarios", () => {
    const storeScenarios = scenarios.filter(({ scenario }) => scenario.id.startsWith("store/"));
    expect(storeScenarios.length).toBeGreaterThan(0);
  });
});

for (const backend of BACKENDS) {
  describe(backend, () => {
    for (const { relativePath, scenario } of scenarios) {
      if (!backendsForPorts(scenario.ports).includes(backend)) continue;
      const name = `${backend} ${scenario.id}`;
      it(name, async () => {
        // No skip path. Both TypeScript backends implement every port, so a
        // scenario the runner cannot bind is a corpus error and must fail
        // naming the port. A skip would let a typo in `ports` quietly retire a
        // scenario from every backend at once.
        const unknown = unsupportedPorts(backend, scenario.ports);
        expect(
          unknown,
          `${scenario.id}: ${backend} cannot bind port(s) ${unknown.join(", ")}`,
        ).toEqual([]);

        // Same rule for optional capabilities, and for the same reason: a
        // scenario that declares `vec0` and then runs on a backend without it
        // proves the fallback path, not the capability. Hard failure, no skip.
        const missing = unsupportedCapabilities(backend, scenario.capabilities ?? []);
        expect(
          missing,
          `${scenario.id}: ${backend} lacks capability(ies) ${missing.join(", ")}`,
        ).toEqual([]);

        const dir = relativePath.slice(0, relativePath.indexOf("/"));
        executed[backend] ??= {};
        executed[backend][dir] = (executed[backend][dir] ?? 0) + 1;
        totalExecuted += 1;

        const { target, dispose } = openTarget(backend, scenario);
        try {
          for (const [index, step] of (scenario.steps as Step[]).entries()) {
            const outcome = await executeStep(target, step);
            if (step.expect === undefined) {
              expect(
                outcome.ok,
                `${scenario.id} step ${index} (${step.op}): setup step threw ${
                  outcome.ok ? "" : outcome.message
                }`,
              ).toBe(true);
              continue;
            }
            const diff = compareExpect(step.expect as Expect, outcome);
            expect(diff, `${scenario.id} step ${index} (${step.op}): ${diff}`).toBeNull();
          }
        } finally {
          dispose();
        }
      });
    }
  });
}

// ── Guard the guard ─────────────────────────────────────────────────────────
// Presence-gated loops assert nothing when the corpus is empty. These run after
// the replay and check the corpus itself, not the backends.
afterAll(() => {
  expect(totalExecuted, "no conformance scenario was executed").toBeGreaterThan(0);
  const present = new Set(scenarios.map(({ relativePath }) => relativePath.split("/")[0]));
  for (const dir of KNOWN_DIRS) {
    if (!present.has(dir)) continue;
    const selected = new Set(scenarios.filter(({ relativePath }) => relativePath.startsWith(`${dir}/`)).flatMap(({ scenario }) => backendsForPorts(scenario.ports)));
    for (const backend of selected) {
      expect(
        executed[backend]?.[dir] ?? 0,
        `${backend} executed no scenario from conformance/${dir}`,
      ).toBeGreaterThan(0);
    }
  }
  expect(present.has("store"), "the corpus has no store scenarios").toBe(true);
});

// ── Conformance tooling ─────────────────────────────────────────────────────
// The generator and the replay share these two helpers. Neither is exercised by
// the corpus itself: a validator that erases a failure produces a corpus that
// agrees with itself, and a runner that picks silently among conflicting ports
// never reaches a scenario the corpus would reject.

describe("ajvValidatorFactory", () => {
  const pathsOf = (schema: JsonSchemaDocument, value: unknown): string[][] =>
    ajvValidatorFactory(schema)(value).map((issue) => [...(issue.path ?? [])].map(String));

  it("keeps a `not` failure, which has no branch failure underneath it", () => {
    const schema = { type: "object", properties: { x: { not: { const: "bad" } } } };
    expect(pathsOf(schema, { x: "bad" })).toEqual([["x"]]);
    expect(pathsOf(schema, { x: "fine" })).toEqual([]);
  });

  it("keeps a oneOf matched by more than one branch", () => {
    const schema = {
      type: "object",
      properties: { v: { oneOf: [{ type: "number" }, { type: "integer" }] } },
    };
    expect(pathsOf(schema, { v: 1 })).toEqual([["v"]]);
  });

  it("drops the aggregate when a branch failure covers its path", () => {
    const schema = {
      type: "object",
      properties: {
        v: { oneOf: [{ type: "object", required: ["a"], properties: { a: { type: "string" } } }] },
      },
    };
    expect(pathsOf(schema, { v: { a: 1 } })).toEqual([["v", "a"]]);
  });
});

describe("targetKindFor", () => {
  it("selects the filesystem backend only for the Markdown adapter contract", () => {
    expect(backendsForPorts(["store_markdown"])).toEqual(["markdown"]);
    expect(backendsForPorts(["atomic"])).toEqual(["memory", "sqlite", "node-sqlite"]);
    expect(unsupportedPorts("markdown", ["atomic"])).toEqual(["atomic"]);
    expect(unsupportedCapabilities("markdown", ["listWhereIn"])).toEqual(["listWhereIn"]);
    expect(targetKindFor(["store_markdown"])).toBe("store_markdown");
  });
  it("resolves the single non-store port", () => {
    expect(targetKindFor(["fixtures"])).toBe("fixtures");
    expect(targetKindFor(["kv", "collection", "atomic"])).toBe("store");
    expect(targetKindFor(["hash", "kv"])).toBe("hash");
  });

  it("refuses two different non-store ports, naming both", () => {
    expect(() => targetKindFor(["fixtures", "hash"])).toThrowError(
      "a scenario names several non-store ports: fixtures, hash.",
    );
  });

  it("refuses a port with no target", () => {
    expect(() => targetKindFor(["nonsense"])).toThrowError("no target for ports");
    expect(() => targetKindFor([])).toThrowError("no target for ports");
  });
});
