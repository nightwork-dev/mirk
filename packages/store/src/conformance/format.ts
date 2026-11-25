// ─── Conformance scenario format ────────────────────────────────────────────
// The on-disk shape of a `conformance/**/*.json` file, declared once. Every
// runner in every language reads this shape. The JSON Schema below is the
// language-neutral copy of the same declaration and is written to
// `conformance/scenario.schema.json` by the generator.
//
// Zero native dependencies: this module and its siblings (define, runner,
// compare) are pure logic so the vitest replay and the Python port's
// counterpart describe the same contract. Backend construction, which does
// touch better-sqlite3, lives in ./backends.ts.
//
// Scenario files are GENERATED, never authored. See conformance/README.md.

/** Exact deep equality against the step's JSON-normalized result. */
export interface ExpectValue {
  value: unknown;
}

/** A list of records compared position by position.
 *
 *  - `approxFields` compare within `tol` instead of exactly.
 *  - `ignoreFields` are removed from BOTH sides before comparing, for values
 *    that are real output but not cross-backend contract (bm25 scores, say,
 *    where ranking and `meta` are contract and the float is not).
 *  - Every other field compares exactly. Length and order are always exact.
 *
 *  Both modifiers may appear on the same expectation. */
export interface ExpectValues {
  values: unknown[];
  approxFields?: string[];
  ignoreFields?: string[];
  tol?: number;
}

/** Ordered result ids only, for contracts that fix ranking but nothing else. */
export interface ExpectIds {
  ids: string[];
}

/** The step must throw, and the exception's message must equal this string
 *  exactly. Messages are contract, not codes or classes. */
export interface ExpectThrows {
  throws: string;
}

/** The set of instance paths a `validate` result reported as schema-invalid.
 *
 *  Two JSON Schema engines (Ajv here, `jsonschema` in Python) word every
 *  message differently and count errors differently, so a message is not
 *  contract and a `throws` form cannot express this. What IS contract is WHICH
 *  parts of WHICH fixture failed: a sorted, de-duplicated list of
 *  `"<ref>#<instancePath>"`, where `instancePath` is the dot-joined leaf path
 *  `formatIssuePath` renders (`palette.0.hex`; the empty string for the whole
 *  document).
 *
 *  The step also fails if the result carries a diagnostic whose code is not
 *  `schema-invalid` — use a `value` expect for those — or if `ok` disagrees
 *  with the list being empty. */
export interface ExpectInvalidPaths {
  invalidPaths: string[];
}

export type Expect = ExpectValue | ExpectValues | ExpectIds | ExpectThrows | ExpectInvalidPaths;

/** One operation against the scenario's target. `op` is a port method name as
 *  spelled in the TypeScript port; `args` are positional JSON values.
 *
 *  A step with no `expect` is setup. Setup is not silence: it must complete
 *  without throwing, on every backend, at generation time and at replay time. */
export interface Step {
  op: string;
  args: unknown[];
  expect?: Expect;
}

/** How the scenario's store is built. Absent means the defaults.
 *
 *  `receiptRetentionMs` also puts the store on a manual clock that starts at
 *  `CONFORMANCE_CLOCK_START_MS` and moves only through the `advanceClock(ms)`
 *  op, which every runner binds on the store target.
 *
 *  `namespace` runs every step through a namespaced view of the store (a
 *  `namespaceStore` binding), so the scenario checks what the binding forwards.
 *  Version tokens from a namespaced view carry the namespace, so a scenario that
 *  sets it avoids the atomic port. `otherNamespace` adds a second view, as
 *  `other:<op>` ops. */
export interface ScenarioStoreOptions {
  receiptRetentionMs?: number;
  namespace?: string;
  /** A second namespace over the same backend. Every store op is also bound to
   *  it as `other:<op>` (`other:put`, `other:listWhereIn`), so a scenario can
   *  assert the first namespace and this one cannot see each other. Needs
   *  `namespace`. */
  otherNamespace?: string;
}

export interface Scenario {
  /** Stable, unique, `<directory>/<name>`. Also the file path under conformance/. */
  id: string;
  title: string;
  /** Ports this scenario touches. A runner skips a scenario whose ports it does
   *  not implement and reports the skip. */
  ports: string[];
  /** Optional capabilities the scenario requires (`listWhereIn`). */
  capabilities: string[];
  store?: ScenarioStoreOptions;
  steps: Step[];
}

export function isExpectValue(expect: Expect): expect is ExpectValue {
  return "value" in expect;
}

export function isExpectValues(expect: Expect): expect is ExpectValues {
  return "values" in expect;
}

export function isExpectIds(expect: Expect): expect is ExpectIds {
  return "ids" in expect;
}

export function isExpectThrows(expect: Expect): expect is ExpectThrows {
  return "throws" in expect;
}

export function isExpectInvalidPaths(expect: Expect): expect is ExpectInvalidPaths {
  return "invalidPaths" in expect;
}

/** The default tolerance for `approxFields`. Vector scores only; ordering, ids,
 *  counts and messages are exact everywhere. */
export const DEFAULT_TOL = 1e-6;

/** JSON Schema (draft 2020-12) for a scenario file. Kept beside the TypeScript
 *  declaration above so the two cannot drift apart unreviewed. */
export const scenarioSchema: Record<string, unknown> = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://mirk.dev/conformance/scenario.schema.json",
  title: "Mirk conformance scenario",
  type: "object",
  additionalProperties: false,
  required: ["id", "title", "ports", "capabilities", "steps"],
  properties: {
    id: { type: "string", minLength: 1 },
    title: { type: "string", minLength: 1 },
    ports: { type: "array", items: { type: "string" }, minItems: 1 },
    capabilities: { type: "array", items: { type: "string" } },
    store: {
      type: "object",
      additionalProperties: false,
      minProperties: 1,
      properties: {
        receiptRetentionMs: { type: "integer", minimum: 1 },
        namespace: { type: "string", minLength: 1 },
        otherNamespace: { type: "string", minLength: 1 },
      },
      dependentRequired: { otherNamespace: ["namespace"] },
    },
    steps: { type: "array", items: { $ref: "#/$defs/step" }, minItems: 1 },
  },
  $defs: {
    step: {
      type: "object",
      additionalProperties: false,
      required: ["op", "args"],
      properties: {
        op: { type: "string", minLength: 1 },
        args: { type: "array" },
        expect: { $ref: "#/$defs/expect" },
      },
    },
    expect: {
      type: "object",
      oneOf: [
        { $ref: "#/$defs/expectValue" },
        { $ref: "#/$defs/expectValues" },
        { $ref: "#/$defs/expectIds" },
        { $ref: "#/$defs/expectThrows" },
        { $ref: "#/$defs/expectInvalidPaths" },
      ],
    },
    expectValue: {
      type: "object",
      additionalProperties: false,
      required: ["value"],
      properties: { value: true },
    },
    // `values` is the only required key. `approxFields`, `tol` and
    // `ignoreFields` are independent optional modifiers, so a scenario may
    // carry either, both, or neither.
    expectValues: {
      type: "object",
      additionalProperties: false,
      required: ["values"],
      properties: {
        values: { type: "array" },
        approxFields: { type: "array", items: { type: "string" }, minItems: 1 },
        ignoreFields: { type: "array", items: { type: "string" }, minItems: 1 },
        tol: { type: "number", exclusiveMinimum: 0 },
      },
    },
    expectIds: {
      type: "object",
      additionalProperties: false,
      required: ["ids"],
      properties: { ids: { type: "array", items: { type: "string" } } },
    },
    expectThrows: {
      type: "object",
      additionalProperties: false,
      required: ["throws"],
      properties: { throws: { type: "string" } },
    },
    // A validation result compared by the set of failing instance paths, never
    // by an engine's message text.
    expectInvalidPaths: {
      type: "object",
      additionalProperties: false,
      required: ["invalidPaths"],
      properties: { invalidPaths: { type: "array", items: { type: "string" } } },
    },
  },
};
