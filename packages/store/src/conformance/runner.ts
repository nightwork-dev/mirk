// ─── Conformance runner ─────────────────────────────────────────────────────
// Executes one scenario step against one backend target. Shared by the
// generator (which derives expectations from the in-memory reference) and by
// the vitest replay (which checks the committed corpus). One code path, so a
// generated expectation and a replayed assertion cannot mean different things.
//
// Zero native dependencies. Backend construction lives in ./backends.ts.
//
// A step never "half succeeds". `executeStep` reports exactly one of two
// outcomes — a JSON-normalized value, or the exact message of the exception the
// call raised — and the comparator decides which one the scenario asked for.

import type { Scenario } from "./format.js";

export type BackendName = "memory" | "sqlite" | "node-sqlite" | "markdown";

/** Which target a scenario's `ports` select. `kv`, `collection` and `atomic`
 *  are one object (SyncStore), so they share the "store" target. `hash` binds a
 *  pure, backend-independent target: canonical JSON and SHA-256. `fixtures`
 *  binds an authored-data loader over the backend store, so a store-source
 *  scenario runs against the real backend. */
export type TargetKind = "store" | "vector" | "search" | "log" | "graph" | "hash" | "fixtures" | "artifact" | "store_markdown" | "coordination" | "queue" | "memory_transaction";

export interface Target {
  kind: TargetKind;
  api: Record<string, unknown>;
}

export type StepOutcome =
  | { ok: true; value: unknown }
  | { ok: false; message: string };

/** Ports each backend implements. Both TypeScript backends implement all five.
 *  A scenario naming anything else is a corpus error, not a capability gap:
 *  runners FAIL on it and name the port. Skipping would let a typo in `ports`
 *  silently retire a scenario from every backend at once. */
const BACKEND_PORTS: Record<BackendName, readonly string[]> = {
  memory: ["kv", "collection", "atomic", "hash", "vector", "search", "log", "graph", "fixtures", "artifact", "coordination", "queue", "memory_transaction"],
  sqlite: ["kv", "collection", "atomic", "hash", "vector", "search", "log", "graph", "fixtures", "artifact", "coordination", "queue"],
  "node-sqlite": ["kv", "collection", "atomic", "hash", "vector", "search", "log", "graph", "fixtures", "artifact", "queue"],
  markdown: ["store_markdown"],
};

export function backendsForPorts(ports: readonly string[]): BackendName[] {
  if (ports.includes("store_markdown")) return ["markdown"];
  if (ports.includes("memory_transaction")) return ["memory"];
  if (ports.includes("coordination")) return ["memory", "sqlite"];
  return ["memory", "sqlite", "node-sqlite"];
}

/** The ports a scenario names that this backend cannot bind. Empty is the only
 *  acceptable answer for a corpus scenario. */
export function unsupportedPorts(backend: BackendName, ports: readonly string[]): string[] {
  const supported = BACKEND_PORTS[backend];
  return ports.filter((port) => !supported.includes(port));
}

/** Port names that bind the backend store itself, and so collapse to one
 *  target rather than competing for it. */
const STORE_PORTS = new Set(["store", "kv", "collection", "atomic"]);

const NON_STORE_KINDS = new Set<string>(["fixtures", "hash", "vector", "search", "log", "graph", "artifact", "store_markdown", "coordination", "queue", "memory_transaction"]);

/** The single target a scenario's steps are dispatched onto.
 *
 *  A scenario naming two DIFFERENT non-store ports has no single target, so it
 *  fails naming both rather than being resolved by the order of the checks. A
 *  silent pick would let `["fixtures", "hash"]` run as a fixtures scenario here
 *  and fail in Python, which raises on the same input. */
export function targetKindFor(ports: readonly string[]): TargetKind {
  const specific = [...new Set(ports.filter((port) => !STORE_PORTS.has(port)))];
  if (specific.length === 0) {
    if (ports.length === 0) throw new Error(`no target for ports ${JSON.stringify(ports)}.`);
    return "store";
  }
  if (specific.length > 1) {
    throw new Error(`a scenario names several non-store ports: ${[...specific].sort().join(", ")}.`);
  }
  const kind = specific[0]!;
  if (!NON_STORE_KINDS.has(kind)) {
    throw new Error(`no target for ports ${JSON.stringify(ports)}.`);
  }
  return kind as TargetKind;
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 && value.every((n) => typeof n === "number");
}

function withVectorField(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (record.vectors && typeof record.vectors === "object") return { ...record, vectors: Object.fromEntries(Object.entries(record.vectors as Record<string, number[]>).map(([name, vector]) => [name, Float32Array.from(vector)])) };
  if (!isNumberArray(record.vector)) return value;
  return { ...record, vector: Float32Array.from(record.vector) };
}

/** Vectors travel through JSON as number arrays. Convert exactly the two places
 *  the vector port takes one: a bare query vector argument, and the `vector`
 *  field of a document (or of each document in a batch). Nothing else is
 *  touched, so a numeric metadata array stays an array. */
/** The four wrapper keys the `hash` target understands. JSON cannot express
 *  `-0`, a non-finite number, an integer above 2^53, a lone surrogate, or raw
 *  bytes, and every one of those is a case the hashing contract turns on. */
const HASH_WRAPPER_KEYS = ["$num", "$codepoints", "$b64", "$utf8"] as const;

const hashEncoder = new TextEncoder();

function hashWrapperKey(value: object): (typeof HASH_WRAPPER_KEYS)[number] | null {
  const keys = Object.keys(value);
  if (keys.length !== 1) return null;
  const key = keys[0] as (typeof HASH_WRAPPER_KEYS)[number];
  return HASH_WRAPPER_KEYS.includes(key) ? key : null;
}

/** Expand hash wrappers recursively. An object with exactly one key from the
 *  wrapper set IS a wrapper; anything else is ordinary data and means itself. */
function expandHashArg(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expandHashArg);
  if (value === null || typeof value !== "object") return value;
  const wrapper = hashWrapperKey(value);
  const record = value as Record<string, unknown>;
  if (wrapper === "$num") return Number(record.$num as string);
  if (wrapper === "$codepoints")
    return String.fromCodePoint(...(record.$codepoints as number[]));
  if (wrapper === "$b64") return base64ToBytes(record.$b64 as string);
  if (wrapper === "$utf8") return hashEncoder.encode(record.$utf8 as string);
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) out[key] = expandHashArg(entry);
  return out;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Decoded by hand so this module keeps its zero-dependency promise: no Buffer,
 *  no atob, nothing that differs between Node and a browser. */
function base64ToBytes(text: string): Uint8Array {
  const body = text.replace(/=+$/, "");
  const bytes = new Uint8Array((body.length * 3) >> 2);
  let accumulator = 0;
  let bits = 0;
  let out = 0;
  for (const character of body) {
    const digit = BASE64_ALPHABET.indexOf(character);
    if (digit < 0) throw new Error(`invalid base64 character ${JSON.stringify(character)}.`);
    accumulator = (accumulator << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[out++] = (accumulator >> bits) & 0xff;
    }
  }
  return bytes;
}

function prepareArgs(kind: TargetKind, args: readonly unknown[]): unknown[] {
  if (kind === "hash") return args.map(expandHashArg);
  if (kind !== "vector") return [...args];
  return args.map((arg) => {
    if (isNumberArray(arg)) return Float32Array.from(arg);
    if (Array.isArray(arg)) return arg.map(withVectorField);
    return withVectorField(arg);
  });
}

function toJsonReady(value: unknown): unknown {
  if (value instanceof Float32Array) return Array.from(value);
  if (Array.isArray(value)) return value.map(toJsonReady);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined) continue;
      out[key] = toJsonReady(entry);
    }
    return out;
  }
  return value;
}

/** Normalize a live result to JSON: Float32Array becomes number[], `undefined`
 *  object properties are stripped, and a `void` return becomes null. */
function normalizeResult(value: unknown): unknown {
  const ready = toJsonReady(value);
  if (ready === undefined) return null;
  return JSON.parse(JSON.stringify(ready)) as unknown;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Dispatch `step.op` to a method of the same name on the target, with the
 * step's positional args. Async targets (graph) are awaited.
 *
 * The two outcomes are symmetric and the comparator treats them as mutually
 * exclusive: `{ ok: true }` carries the JSON-normalized return value, and
 * `{ ok: false }` carries the exception's message string verbatim. Whether a
 * throw is a pass or a failure is never decided here — a step marked `throws`
 * needs `ok: false` with a matching message, and every other step needs
 * `ok: true`.
 */
export async function executeStep(
  target: Target,
  step: { op: string; args: unknown[] },
): Promise<StepOutcome> {
  const method = target.api[step.op];
  if (typeof method !== "function") {
    return { ok: false, message: `unknown op "${step.op}" on the ${target.kind} target.` };
  }
  try {
    const raw: unknown = await (method as (...a: unknown[]) => unknown).apply(
      target.api,
      prepareArgs(target.kind, step.args),
    );
    return { ok: true, value: normalizeResult(raw) };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}

/** What a backend factory is handed: enough of a scenario to pick a target,
 *  size a vector store, and build the store with the scenario's options. */
export type TargetRequest = Pick<Scenario, "ports" | "store"> & {
  steps: ReadonlyArray<{ args: unknown[] }>;
};

/** Where the manual clock of a scenario with `store` options starts:
 *  2026-01-01T00:00:00Z, in milliseconds since the epoch. */
export const CONFORMANCE_CLOCK_START_MS = 1_767_225_600_000;

/** The store options a scenario asks for, and the ops that drive them. Every
 *  store replay passes `options` to the store it builds and merges `api` into
 *  the store target, so `advanceClock(ms)` means the same in each. */
export function scenarioStoreSetup(scenario: Pick<Scenario, "store">): {
  options: { receiptRetentionMs?: number; now?: () => number };
  api: Record<string, unknown>;
  /** The namespace every step runs under, when the scenario asks for one. */
  namespace?: string;
  /** The second namespace, bound as `other:<op>`. */
  otherNamespace?: string;
} {
  const store = scenario.store;
  if (store === undefined) return { options: {}, api: {} };
  const namespace = {
    ...(store.namespace === undefined ? {} : { namespace: store.namespace }),
    ...(store.otherNamespace === undefined ? {} : { otherNamespace: store.otherNamespace }),
  };
  if (store.receiptRetentionMs === undefined) return { options: {}, api: {}, ...namespace };
  let now = CONFORMANCE_CLOCK_START_MS;
  return {
    options: { receiptRetentionMs: store.receiptRetentionMs, now: () => now },
    api: {
      advanceClock: (ms: number) => {
        now += ms;
        return null;
      },
    },
    ...namespace,
  };
}

/** The store ops a scenario's steps call: the ops of `viewOf(setup.namespace)`
 *  (the plain store when the scenario sets no namespace), plus the ops of
 *  `viewOf(setup.otherNamespace)` as `other:<op>` when it sets a second one.
 *  `viewOf` binds the backend's store ops to the namespace it is given, and the
 *  caller picks the sync or async namespace wrapper. */
export function namespacedStoreApi(
  setup: Pick<ReturnType<typeof scenarioStoreSetup>, "namespace" | "otherNamespace">,
  viewOf: (namespace: string | undefined) => Record<string, unknown>,
): Record<string, unknown> {
  const api = viewOf(setup.namespace);
  if (setup.otherNamespace === undefined) return api;
  for (const [name, op] of Object.entries(viewOf(setup.otherNamespace))) api[`other:${name}`] = op;
  return api;
}
