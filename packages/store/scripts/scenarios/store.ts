// ─── Scenarios: KV and collection ───────────────────────────────────────────
// The first corpus entries. Each one translates a behavior already asserted by
// `src/store.test.ts` (digest-kv section 8, the `[T]` items), so the generated
// expectations are cross-checked by an independent unit assertion rather than
// self-certifying.
//
// Behaviors where the two backends disagree today are deliberately absent: a
// divergence is a bug in one backend, not a corpus option, and it gets its
// scenario in the same commit as its fix.

import { defineScenario } from "../../src/conformance/define.js";

const PROJECTS = [
  { id: "p1", name: "alpha", category: "ai", priority: 1, pinned: true },
  { id: "p2", name: "bravo", category: "ai", priority: 2, pinned: false },
  { id: "p3", name: "charlie", category: "web", priority: 3, pinned: true },
  { id: "p4", name: "delta", category: "web", priority: 4, pinned: true },
  { id: "p5", name: "echo", category: "ops", priority: 5, pinned: false },
];

const seedProjects = PROJECTS.map((item) => ({
  op: "put",
  args: ["projects", item] as unknown[],
}));

/** `"%$;**@"` and `"~,~$(*"` both sanitize to `______` and both hash to
 *  `jqoxun` under the 32-bit FNV-1a in `sql.ts`. */
const COLLIDING_A = "%$;**@";
const COLLIDING_B = "~,~$(*";

const BULK = Array.from({ length: 10 }, (_, i) => ({
  id: `item-${i}`,
  index: i,
  label: `label ${i}`,
}));

export const scenarios = [
  // ── KV ──────────────────────────────────────────────────────────────────
  defineScenario({
    id: "store/kv-get-missing",
    title: "get on an empty store returns null",
    ports: ["kv"],
    steps: [{ op: "get", args: ["nonexistent"], expect: { value: true } }],
  }),

  defineScenario({
    id: "store/kv-set-get-string",
    title: "a string value round-trips through set and get",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["greeting", "hello"] },
      { op: "get", args: ["greeting"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-set-get-object",
    title: "a nested object value round-trips through set and get",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["obj", { name: "mirk", count: 3, nested: { ok: true } }] },
      { op: "get", args: ["obj"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-set-overwrites",
    title: "set on an existing key overwrites the previous value",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["key", "first"] },
      { op: "set", args: ["key", "second"] },
      { op: "get", args: ["key"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-has-missing",
    title: "has is false for a key that was never set",
    ports: ["kv"],
    steps: [{ op: "has", args: ["ghost"], expect: { value: true } }],
  }),

  defineScenario({
    id: "store/kv-has-present",
    title: "has is true for a key that was set",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["present", 1] },
      { op: "has", args: ["present"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-delete-missing",
    title: "delete returns false for a key that was never set",
    ports: ["kv"],
    steps: [{ op: "delete", args: ["ghost"], expect: { value: true } }],
  }),

  defineScenario({
    id: "store/kv-delete-existing",
    title: "delete returns true for an existing key and get is null afterwards",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["doomed", "value"] },
      { op: "delete", args: ["doomed"], expect: { value: true } },
      { op: "get", args: ["doomed"], expect: { value: true } },
      { op: "has", args: ["doomed"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-keys-all",
    title: "keys with no prefix returns every key",
    ports: ["kv"],
    // Inserted out of order: the returned order is code point ascending, not
    // the insertion order the Map happens to keep.
    steps: [
      { op: "set", args: ["gamma", 3] },
      { op: "set", args: ["alpha", 1] },
      { op: "set", args: ["beta", 2] },
      { op: "keys", args: [], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-keys-prefix",
    title: "keys with a prefix returns only the keys under that prefix",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["ns:alpha", 1] },
      { op: "set", args: ["ns:beta", 2] },
      { op: "set", args: ["other:gamma", 3] },
      { op: "keys", args: ["ns:"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-keys-prefix-is-literal",
    title: "an underscore in a key prefix is literal, not a LIKE wildcard",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["a_b", 1] },
      { op: "set", args: ["axb", 2] },
      { op: "set", args: ["a_c", 3] },
      { op: "keys", args: ["a_"], expect: { value: true } },
    ],
  }),

  // ── Collections ─────────────────────────────────────────────────────────
  defineScenario({
    id: "store/collection-list-all",
    title: "list with no filter returns every item in insertion order",
    ports: ["collection"],
    steps: [...seedProjects, { op: "list", args: ["projects"], expect: { value: true } }],
  }),

  defineScenario({
    id: "store/collection-get-by-id",
    title: "getById returns the item stored under that id",
    ports: ["collection"],
    steps: [...seedProjects, { op: "getById", args: ["projects", "p2"], expect: { value: true } }],
  }),

  defineScenario({
    id: "store/collection-get-by-id-missing",
    title: "getById returns null for an id that was never put",
    ports: ["collection"],
    steps: [
      ...seedProjects,
      { op: "getById", args: ["projects", "nope"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/collection-put-returns-item",
    title: "put returns the item it was given and getById reads it back",
    ports: ["collection"],
    steps: [
      {
        op: "put",
        args: ["projects", { id: "p6", name: "foxtrot", category: "ai", priority: 6 }],
        expect: { value: true },
      },
      { op: "getById", args: ["projects", "p6"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/collection-put-replaces",
    title: "put on an existing id replaces the stored fields",
    ports: ["collection"],
    steps: [
      ...seedProjects,
      { op: "put", args: ["projects", { id: "p1", name: "alpha", category: "ai", priority: 0 }] },
      { op: "getById", args: ["projects", "p1"], expect: { value: true } },
      { op: "count", args: ["projects"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/collection-remove-existing",
    title: "remove returns true for an existing item and getById is null afterwards",
    ports: ["collection"],
    steps: [
      ...seedProjects,
      { op: "remove", args: ["projects", "p3"], expect: { value: true } },
      { op: "getById", args: ["projects", "p3"], expect: { value: true } },
      { op: "count", args: ["projects"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/collection-remove-missing",
    title: "remove returns false for an id that was never put",
    ports: ["collection"],
    steps: [...seedProjects, { op: "remove", args: ["projects", "nope"], expect: { value: true } }],
  }),

  defineScenario({
    id: "store/collection-count-all",
    title: "count with no filter is the number of items in the collection",
    ports: ["collection"],
    steps: [...seedProjects, { op: "count", args: ["projects"], expect: { value: true } }],
  }),

  defineScenario({
    id: "store/collection-count-unused",
    title: "count on a collection that was never written is zero",
    ports: ["collection"],
    steps: [{ op: "count", args: ["never-used"], expect: { value: true } }],
  }),

  defineScenario({
    id: "store/collection-list-unused",
    title: "list on a collection that was never written is empty",
    ports: ["collection"],
    steps: [{ op: "list", args: ["never-used"], expect: { value: true } }],
  }),

  defineScenario({
    id: "store/collection-nested-json-roundtrip",
    title: "a deeply nested item body round-trips exactly",
    ports: ["collection"],
    steps: [
      {
        op: "put",
        args: [
          "docs",
          {
            id: "d1",
            nested: { deep: { value: [1, 2, 3] } },
            tags: ["a", "b"],
            flag: false,
            empty: null,
          },
        ],
      },
      { op: "getById", args: ["docs", "d1"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/collection-bulk-roundtrip",
    title: "many items put in one collection all read back by id",
    ports: ["collection"],
    steps: [
      ...BULK.map((item) => ({ op: "put", args: ["bulk", item] as unknown[] })),
      { op: "count", args: ["bulk"], expect: { value: true } },
      { op: "getById", args: ["bulk", "item-0"], expect: { value: true } },
      { op: "getById", args: ["bulk", "item-4"], expect: { value: true } },
      { op: "getById", args: ["bulk", "item-9"], expect: { value: true } },
      { op: "list", args: ["bulk"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/collection-names-do-not-alias",
    title: "collection names that sanitize alike stay physically distinct",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["foo-bar", { id: "x", v: 1 }] },
      { op: "put", args: ["foo_bar", { id: "x", v: 2 }] },
      { op: "getById", args: ["foo-bar", "x"], expect: { value: true } },
      { op: "getById", args: ["foo_bar", "x"], expect: { value: true } },
      { op: "count", args: ["foo-bar"], expect: { value: true } },
      { op: "count", args: ["foo_bar"], expect: { value: true } },
    ],
  }),

  // ── KV: code point ordering and edge cases ───────────────────────────────
  defineScenario({
    id: "store/kv-keys-code-point-order",
    title: "keys returns code point ascending order, not insertion order",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["B", 1] },
      { op: "set", args: ["a", 2] },
      { op: "set", args: ["Z", 3] },
      { op: "set", args: ["ä", 4] },
      { op: "keys", args: [], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-keys-astral-code-point-order",
    title: "an astral key sorts after U+FFFD, which UTF-16 code unit order reverses",
    ports: ["kv"],
    // U+1F525 is the surrogate pair D83D DD25. Compared as UTF-16 code units it
    // sorts BEFORE U+FFFD (D83D < FFFD); compared as code points, or as the UTF-8
    // bytes SQLite's BINARY collation uses, it sorts after.
    steps: [
      { op: "set", args: ["\u{1F525}", 1] },
      { op: "set", args: ["�", 2] },
      { op: "keys", args: [], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-set-null-stores-a-value",
    title: "set of null stores a value: has is true and get is null",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["nulled", null] },
      { op: "has", args: ["nulled"], expect: { value: true } },
      { op: "get", args: ["nulled"], expect: { value: true } },
      { op: "get", args: ["never-set"], expect: { value: true } },
      { op: "keys", args: [], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-keys-empty-prefix",
    title: "an empty prefix behaves like no prefix at all",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["b", 1] },
      { op: "set", args: ["a", 2] },
      { op: "keys", args: [""], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-keys-unicode-prefix",
    title: "a prefix matches keys carrying non-ASCII characters",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["emoji-\u{1F525}", 1] },
      { op: "set", args: ["emoji-water", 2] },
      { op: "set", args: ["other", 3] },
      { op: "keys", args: ["emoji-"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-empty-key",
    title: "the empty string is a valid, addressable key",
    ports: ["kv"],
    steps: [
      { op: "set", args: ["", "root"] },
      { op: "has", args: [""], expect: { value: true } },
      { op: "get", args: [""], expect: { value: true } },
      { op: "keys", args: [], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/kv-mixed-array-roundtrip",
    title: "an array of mixed scalars, objects, nulls and arrays round-trips exactly",
    ports: ["kv"],
    steps: [
      {
        op: "set",
        args: ["mixed", [1, "two", null, true, { a: [false, null] }, [], {}]],
      },
      { op: "get", args: ["mixed"], expect: { value: true } },
    ],
  }),

  // ── Collections: insertion order and identity ───────────────────────────
  defineScenario({
    id: "store/collection-default-order-is-insertion",
    title: "list with no sortBy returns items in the order they were put",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "c" }] },
      { op: "put", args: ["items", { id: "a" }] },
      { op: "put", args: ["items", { id: "b" }] },
      { op: "list", args: ["items"], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/collection-reput-keeps-position",
    title: "putting an existing id again updates it in place without moving it",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "a", v: 1 }] },
      { op: "put", args: ["items", { id: "b", v: 2 }] },
      { op: "put", args: ["items", { id: "c", v: 3 }] },
      { op: "put", args: ["items", { id: "a", v: 99 }] },
      { op: "list", args: ["items"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/collection-remove-then-readd-moves-to-end",
    title: "removing an item and putting it back moves it to the end of list",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "a" }] },
      { op: "put", args: ["items", { id: "b" }] },
      { op: "put", args: ["items", { id: "c" }] },
      { op: "remove", args: ["items", "a"] },
      { op: "put", args: ["items", { id: "a" }] },
      { op: "list", args: ["items"], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/collection-empty-item-id",
    title: "the empty string is a valid, addressable item id",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "", v: 1 }] },
      { op: "getById", args: ["items", ""], expect: { value: true } },
      { op: "count", args: ["items"], expect: { value: true } },
      { op: "remove", args: ["items", ""], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/collection-empty-name-throws",
    title: "an empty collection name is rejected by every collection operation",
    ports: ["collection"],
    steps: [
      { op: "list", args: [""], expect: { throws: true } },
      { op: "count", args: [""], expect: { throws: true } },
      { op: "getById", args: ["", "x"], expect: { throws: true } },
      { op: "put", args: ["", { id: "x" }], expect: { throws: true } },
      { op: "remove", args: ["", "x"], expect: { throws: true } },
    ],
  }),

  defineScenario({
    id: "store/collection-sort-by-astral-id",
    title: "sorting by id puts U+FFFD before an astral character",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "\u{1F525}" }] },
      { op: "put", args: ["items", { id: "�" }] },
      { op: "list", args: ["items", { sortBy: "id" }], expect: { ids: true } },
    ],
  }),

  // ── where ───────────────────────────────────────────────────────────────
  defineScenario({
    id: "store/where-number-and-string-do-not-cross-match",
    title: "a numeric where value never matches the same digits stored as text",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "n", v: 1 }] },
      { op: "put", args: ["items", { id: "s", v: "1" }] },
      { op: "list", args: ["items", { where: { v: 1 } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { v: "1" } }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/where-empty-object-is-a-no-op",
    title: "an empty where clause filters nothing out",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "a" }] },
      { op: "put", args: ["items", { id: "b" }] },
      { op: "list", args: ["items", { where: {} }], expect: { ids: true } },
      { op: "count", args: ["items", { where: {} }], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/where-boolean-is-not-a-number",
    title: "where distinguishes true from 1 and false from 0 in the same field",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "true", v: true }] },
      { op: "put", args: ["items", { id: "one", v: 1 }] },
      { op: "put", args: ["items", { id: "false", v: false }] },
      { op: "put", args: ["items", { id: "zero", v: 0 }] },
      { op: "list", args: ["items", { where: { v: true } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { v: 1 } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { v: false } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { v: 0 } }], expect: { ids: true } },
      { op: "count", args: ["items", { where: { v: true } }], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/where-non-scalar-value-throws",
    title: "an object or array where value is rejected, not treated as no match",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "a", v: { x: 1 } }] },
      { op: "list", args: ["items", { where: { v: { x: 1 } } }], expect: { throws: true } },
      { op: "list", args: ["items", { where: { v: [1, 2] } }], expect: { throws: true } },
      { op: "count", args: ["items", { where: { v: { x: 1 } } }], expect: { throws: true } },
    ],
  }),

  defineScenario({
    id: "store/where-null-matches-explicit-null-only",
    title: "where null matches a stored null and never a missing field",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "explicit", x: null }] },
      { op: "put", args: ["items", { id: "missing" }] },
      { op: "put", args: ["items", { id: "valued", x: 5 }] },
      { op: "list", args: ["items", { where: { x: null } }], expect: { ids: true } },
      { op: "count", args: ["items", { where: { x: null } }], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/where-dotted-name-is-one-top-level-key",
    title: "a dotted where field is one literal top-level key, never a nested path",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "flat", "a.b": 1 }] },
      { op: "put", args: ["items", { id: "nested", a: { b: 1 } }] },
      { op: "list", args: ["items", { where: { "a.b": 1 } }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/field-names-with-json-escapes",
    title: "field names holding a double quote, a backslash or a newline name that key in where, sortBy and listWhereIn",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "a", 'q"uote': "x", "back\\slash": 2, "new\nline": "b" }] },
      { op: "put", args: ["items", { id: "b", 'q"uote': "y", "back\\slash": 1, "new\nline": "a" }] },
      { op: "put", args: ["items", { id: "c", "back\\slash": 3 }] },
      { op: "list", args: ["items", { where: { 'q"uote': "x" } }], expect: { ids: true } },
      { op: "count", args: ["items", { where: { "back\\slash": 1 } }], expect: { value: true } },
      { op: "list", args: ["items", { sortBy: "back\\slash", sortDir: "desc" }], expect: { ids: true } },
      { op: "list", args: ["items", { sortBy: "new\nline" }], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", 'q"uote', ["y"]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "new\nline", ["a", "b"]], expect: { ids: true } },
    ],
  }),

  // ── range filters and ensureIndex ───────────────────────────────────────
  defineScenario({
    id: "store/where-range-numbers",
    title: "a number bound compares only numbers; strings, booleans, null and missing never match",
    ports: ["collection"],
    steps: [
      { op: "ensureIndex", args: ["items", "n"], expect: { value: true } },
      { op: "put", args: ["items", { id: "int", n: 5 }] },
      { op: "put", args: ["items", { id: "real", n: 2.5 }] },
      { op: "put", args: ["items", { id: "negative", n: -1 }] },
      { op: "put", args: ["items", { id: "zero", n: 0 }] },
      { op: "put", args: ["items", { id: "text", n: "9" }] },
      { op: "put", args: ["items", { id: "true", n: true }] },
      { op: "put", args: ["items", { id: "false", n: false }] },
      { op: "put", args: ["items", { id: "null", n: null }] },
      { op: "put", args: ["items", { id: "missing" }] },
      { op: "ensureIndex", args: ["items", "n"], expect: { value: true } },
      { op: "list", args: ["items", { where: { n: { gte: 0 } } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { n: { gt: 0 } } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { n: { lt: 2.5 } } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { n: { lte: 2.5 } } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { n: { gt: 1 } }, sortBy: "n", sortDir: "desc" }], expect: { ids: true } },
      { op: "count", args: ["items", { where: { n: { gte: -1 } } }], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/where-range-strings-by-code-point",
    title: "a string bound compares only strings, by Unicode code point",
    ports: ["collection"],
    steps: [
      { op: "ensureIndex", args: ["items", "s"], expect: { value: true } },
      { op: "put", args: ["items", { id: "upper", s: "B" }] },
      { op: "put", args: ["items", { id: "lower", s: "a" }] },
      { op: "put", args: ["items", { id: "accent", s: "é" }] },
      { op: "put", args: ["items", { id: "fullwidth", s: "～" }] },
      { op: "put", args: ["items", { id: "astral", s: "😀" }] },
      { op: "put", args: ["items", { id: "date", s: "2026-10-23T12:00:00Z" }] },
      { op: "put", args: ["items", { id: "number", s: 7 }] },
      { op: "put", args: ["items", { id: "empty", s: "" }] },
      { op: "list", args: ["items", { where: { s: { gt: "B" } } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { s: { gte: "B" } } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { s: { lt: "a" } } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { s: { gt: "～" } } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { s: { lte: "z" } } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { s: { gte: "2026-10-23" } } }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/where-range-combines-with-other-filters",
    title: "two bounds on one field, an equality on another, sortBy, paging and count compose",
    ports: ["collection"],
    steps: [
      { op: "ensureIndex", args: ["items", "at"], expect: { value: true } },
      { op: "ensureIndex", args: ["items", "kind"], expect: { value: true } },
      { op: "put", args: ["items", { id: "1", at: 1, kind: "a" }] },
      { op: "put", args: ["items", { id: "2", at: 2, kind: "b" }] },
      { op: "put", args: ["items", { id: "3", at: 3, kind: "a" }] },
      { op: "put", args: ["items", { id: "4", at: 4, kind: "a" }] },
      { op: "put", args: ["items", { id: "5", at: 5, kind: "a" }] },
      { op: "list", args: ["items", { where: { at: { gte: 2, lt: 5 } } }], expect: { ids: true } },
      {
        op: "list",
        args: ["items", { where: { at: { gt: 1 }, kind: "a" }, sortBy: "at", sortDir: "desc", limit: 2 }],
        expect: { ids: true },
      },
      { op: "count", args: ["items", { where: { at: { gt: 1, lte: 4 }, kind: "a" } }], expect: { value: true } },
      { op: "list", args: ["items", { where: { at: { gte: 1, lt: "z" } } }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/where-range-invalid-bound-throws",
    title: "a range bound that is not a finite number or a string is rejected, even on an empty collection",
    ports: ["collection"],
    steps: [
      { op: "list", args: ["items", { where: { n: { gte: null } } }], expect: { throws: true } },
      { op: "list", args: ["items", { where: { n: { gt: true } } }], expect: { throws: true } },
      { op: "count", args: ["items", { where: { n: { lt: [1] } } }], expect: { throws: true } },
      { op: "list", args: ["items", { where: { n: { lte: { x: 1 } } } }], expect: { throws: true } },
      { op: "list", args: ["items", { where: { n: { gte: 1, eq: 1 } } }], expect: { throws: true } },
      { op: "list", args: ["items", { where: { n: {} } }], expect: { throws: true } },
    ],
  }),

  defineScenario({
    id: "store/ensure-index-changes-no-result",
    title: "ensureIndex is idempotent, creates an empty collection, and leaves every query's answer alone",
    ports: ["collection"],
    steps: [
      { op: "ensureIndex", args: ["items", 'q"uote'], expect: { value: true } },
      { op: "ensureIndex", args: ["items", 'q"uote'], expect: { value: true } },
      { op: "ensureIndex", args: ["items", "it's"], expect: { value: true } },
      { op: "list", args: ["items"], expect: { ids: true } },
      { op: "put", args: ["items", { id: "a", 'q"uote': "x", "it's": 2 }] },
      { op: "put", args: ["items", { id: "b", 'q"uote': "y", "it's": 1 }] },
      { op: "put", args: ["items", { id: "c", 'q"uote': null }] },
      { op: "list", args: ["items", { where: { 'q"uote': "y" } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { 'q"uote': null } }], expect: { ids: true } },
      { op: "list", args: ["items", { sortBy: "it's" }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/ensure-index-over-several-fields",
    title: "an index over several fields is idempotent, takes a one-field list, and leaves every query's answer alone",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "ensureIndex", args: ["items", ["kind", "state"]], expect: { value: true } },
      { op: "ensureIndex", args: ["items", ["kind", "state"]], expect: { value: true } },
      { op: "ensureIndex", args: ["items", ["kind"]], expect: { value: true } },
      { op: "ensureIndex", args: ["items", ["kind", "kind", "at"]], expect: { value: true } },
      { op: "put", args: ["items", { id: "1", kind: "a", state: "open", at: 3 }] },
      { op: "put", args: ["items", { id: "2", kind: "b", state: "open", at: 1 }] },
      { op: "put", args: ["items", { id: "3", kind: "a", state: "done", at: 2 }] },
      { op: "put", args: ["items", { id: "4", kind: "a", state: "open", at: 1 }] },
      { op: "put", args: ["items", { id: "5", kind: "a", at: 5 }] },
      { op: "list", args: ["items", { where: { kind: "a", state: "open" } }], expect: { ids: true } },
      { op: "list", args: ["items", { where: { state: "open", kind: "a" }, sortBy: "at", sortDir: "desc" }], expect: { ids: true } },
      { op: "count", args: ["items", { where: { kind: "a", state: "open", at: { gte: 2 } } }], expect: { value: true } },
      {
        op: "listWhereIn",
        args: ["items", "kind", ["a", "b"], { where: { state: "open" }, sortBy: "at", limit: 2 }],
        expect: { ids: true },
      },
    ],
  }),

  defineScenario({
    id: "store/ensure-index-rejects-an-empty-field-list",
    title: "ensureIndex rejects an empty list of fields",
    ports: ["collection"],
    steps: [
      { op: "ensureIndex", args: ["items", []], expect: { throws: true } },
      { op: "ensureIndex", args: ["items", [1]], expect: { throws: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-with-range-filter",
    title: "listWhereIn applies a range in its filter and rejects an invalid bound",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "ensureIndex", args: ["items", "kind"], expect: { value: true } },
      { op: "put", args: ["items", { id: "1", at: 1, kind: "a" }] },
      { op: "put", args: ["items", { id: "2", at: 2, kind: "b" }] },
      { op: "put", args: ["items", { id: "3", at: 3, kind: "a" }] },
      { op: "put", args: ["items", { id: "4", at: 4, kind: "c" }] },
      {
        op: "listWhereIn",
        args: ["items", "kind", ["a", "b"], { where: { at: { lte: 3 } }, sortBy: "at", sortDir: "desc" }],
        expect: { ids: true },
      },
      { op: "listWhereIn", args: ["items", "kind", ["a"], { where: { at: { gte: null } } }], expect: { throws: true } },
    ],
  }),

  // ── sortBy / sortDir ────────────────────────────────────────────────────
  defineScenario({
    id: "store/sort-ties-keep-insertion-order",
    title: "items with equal sort values stay in the order they were put",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "c", n: 1 }] },
      { op: "put", args: ["items", { id: "a", n: 1 }] },
      { op: "put", args: ["items", { id: "b", n: 1 }] },
      { op: "list", args: ["items", { sortBy: "n" }], expect: { ids: true } },
      { op: "list", args: ["items", { sortBy: "n", sortDir: "desc" }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/sort-strings-are-case-sensitive",
    title: "string sorting is by code point, so every uppercase letter precedes lowercase",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "1", s: "b" }] },
      { op: "put", args: ["items", { id: "2", s: "A" }] },
      { op: "put", args: ["items", { id: "3", s: "a" }] },
      { op: "put", args: ["items", { id: "4", s: "B" }] },
      { op: "list", args: ["items", { sortBy: "s" }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/sort-booleans-false-before-true",
    title: "false sorts before true",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "t", v: true }] },
      { op: "put", args: ["items", { id: "f", v: false }] },
      { op: "list", args: ["items", { sortBy: "v" }], expect: { ids: true } },
      { op: "list", args: ["items", { sortBy: "v", sortDir: "desc" }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/sort-zero-before-null",
    title: "zero is a value and sorts before an explicit null",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "zero", n: 0 }] },
      { op: "put", args: ["items", { id: "null", n: null }] },
      { op: "put", args: ["items", { id: "negative", n: -1 }] },
      { op: "list", args: ["items", { sortBy: "n" }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/sort-nulls-and-missing-last-in-both-directions",
    title: "null and missing sort values land last ascending and descending",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "two", n: 2 }] },
      { op: "put", args: ["items", { id: "missing" }] },
      { op: "put", args: ["items", { id: "one", n: 1 }] },
      { op: "put", args: ["items", { id: "null", n: null }] },
      { op: "list", args: ["items", { sortBy: "n" }], expect: { ids: true } },
      { op: "list", args: ["items", { sortBy: "n", sortDir: "desc" }], expect: { ids: true } },
    ],
  }),

  // ── limit / offset ──────────────────────────────────────────────────────
  defineScenario({
    id: "store/limit-zero-returns-nothing",
    title: "a limit of zero returns no rows",
    ports: ["collection"],
    steps: [...seedProjects, { op: "list", args: ["projects", { limit: 0 }], expect: { ids: true } }],
  }),

  defineScenario({
    id: "store/limit-fractional-truncates",
    title: "a fractional limit truncates toward zero",
    ports: ["collection"],
    steps: [
      ...seedProjects,
      { op: "list", args: ["projects", { limit: 1.9 }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/limit-negative-returns-nothing",
    title: "a negative limit clamps to zero rather than meaning no limit",
    ports: ["collection"],
    steps: [
      ...seedProjects,
      { op: "list", args: ["projects", { limit: -1 }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/offset-negative-is-zero",
    title: "a negative offset is treated as no offset",
    ports: ["collection"],
    steps: [
      ...seedProjects,
      { op: "list", args: ["projects", { offset: -2 }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/offset-past-the-end-is-empty",
    title: "an offset beyond the last row returns nothing",
    ports: ["collection"],
    steps: [
      ...seedProjects,
      { op: "list", args: ["projects", { offset: 99 }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/offset-without-limit-returns-the-tail",
    title: "an offset with no limit returns every row after the offset",
    ports: ["collection"],
    steps: [
      ...seedProjects,
      { op: "list", args: ["projects", { offset: 3 }], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/offset-then-limit-applied-after-sort",
    title: "offset and limit page a sorted result, not the insertion order",
    ports: ["collection"],
    steps: [
      ...seedProjects,
      {
        op: "list",
        args: ["projects", { sortBy: "priority", sortDir: "desc", offset: 1, limit: 2 }],
        expect: { ids: true },
      },
    ],
  }),

  defineScenario({
    id: "store/count-ignores-sort-limit-and-offset",
    title: "count answers how many match the where clause and ignores paging",
    ports: ["collection"],
    steps: [
      { op: "put", args: ["items", { id: "a", k: 1 }] },
      { op: "put", args: ["items", { id: "b", k: 1 }] },
      { op: "put", args: ["items", { id: "c", k: 1 }] },
      { op: "put", args: ["items", { id: "d", k: 2 }] },
      {
        op: "count",
        args: ["items", { where: { k: 1 }, sortBy: "id", limit: 1, offset: 1 }],
        expect: { value: true },
      },
      { op: "count", args: ["items", { limit: 1 }], expect: { value: true } },
    ],
  }),

  // ── listWhereIn ─────────────────────────────────────────────────────────
  defineScenario({
    id: "store/list-where-in-empty-values",
    title: "an empty values list returns nothing without querying",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "a", f: "x" }] },
      { op: "listWhereIn", args: ["items", "f", []], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-explicit-null",
    title: "null among the values matches a stored null and never a missing field",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "explicit", f: null }] },
      { op: "put", args: ["items", { id: "missing" }] },
      { op: "put", args: ["items", { id: "valued", f: 1 }] },
      { op: "listWhereIn", args: ["items", "f", [null]], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-does-not-cross-match-types",
    title: "a numeric value never matches the same digits stored as text",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "n", f: 1 }] },
      { op: "put", args: ["items", { id: "s", f: "1" }] },
      { op: "listWhereIn", args: ["items", "f", [1]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "f", ["1"]], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-booleans",
    title: "boolean values match boolean fields",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "t", f: true }] },
      { op: "put", args: ["items", { id: "f", f: false }] },
      { op: "listWhereIn", args: ["items", "f", [true]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "f", [false]], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-bool-vs-number",
    title: "a boolean value never matches the number it collapses to, and back",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "t", f: true }] },
      { op: "put", args: ["items", { id: "one", f: 1 }] },
      { op: "put", args: ["items", { id: "fa", f: false }] },
      { op: "put", args: ["items", { id: "zero", f: 0 }] },
      { op: "listWhereIn", args: ["items", "f", [true]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "f", [1]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "f", [false]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "f", [0]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "f", [true, 0]], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-duplicate-values",
    title: "a repeated value does not duplicate the row it matches",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "a", f: "x" }] },
      { op: "put", args: ["items", { id: "b", f: "y" }] },
      { op: "listWhereIn", args: ["items", "f", ["x", "x", "y"]], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-where-on-same-field-is-anded",
    title: "a where clause on the IN field narrows the IN rather than replacing it",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "1", f: "a" }] },
      { op: "put", args: ["items", { id: "2", f: "b" }] },
      { op: "put", args: ["items", { id: "3", f: "c" }] },
      {
        op: "listWhereIn",
        args: ["items", "f", ["a", "b"], { where: { f: "b" } }],
        expect: { ids: true },
      },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-default-order-is-insertion",
    title: "listWhereIn with no sortBy returns matches in insertion order",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "c", f: "x" }] },
      { op: "put", args: ["items", { id: "a", f: "x" }] },
      { op: "put", args: ["items", { id: "b", f: "x" }] },
      { op: "listWhereIn", args: ["items", "f", ["x"]], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-mixed-kinds",
    title: "strings, numbers, booleans and null in one values list each match only their own type",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "num", f: 1 }] },
      { op: "put", args: ["items", { id: "real", f: 1.5 }] },
      { op: "put", args: ["items", { id: "text", f: "1" }] },
      { op: "put", args: ["items", { id: "yes", f: true }] },
      { op: "put", args: ["items", { id: "no", f: false }] },
      { op: "put", args: ["items", { id: "zero", f: 0 }] },
      { op: "put", args: ["items", { id: "nil", f: null }] },
      { op: "put", args: ["items", { id: "missing" }] },
      { op: "listWhereIn", args: ["items", "f", ["1", true, null, 1.5]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "f", [1, false]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "f", [true, false, null]], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-quoted-field-names",
    title: "field names containing a single quote, a dot or a backslash name one top-level key",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "a", "it's": "x", "a.b": "dot", "back\\slash'quote": "v" }] },
      { op: "put", args: ["items", { id: "b", "it's": "y", a: { b: "dot" }, "back\\slash'quote": "w" }] },
      { op: "listWhereIn", args: ["items", "back\\slash'quote", ["v"]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "it's", ["x"]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "a.b", ["dot"]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "x') OR 1=1 --", ["x"]], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-sorted-and-paged",
    title: "listWhereIn applies where, sortBy, limit and offset to the matching rows",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "1", f: "a", rank: 3, kind: "keep" }] },
      { op: "put", args: ["items", { id: "2", f: "b", rank: 1, kind: "keep" }] },
      { op: "put", args: ["items", { id: "3", f: "c", rank: 2, kind: "keep" }] },
      { op: "put", args: ["items", { id: "4", f: "a", rank: 4, kind: "drop" }] },
      { op: "put", args: ["items", { id: "5", f: "b", kind: "keep" }] },
      { op: "put", args: ["items", { id: "6", f: "z", rank: 0, kind: "keep" }] },
      {
        op: "listWhereIn",
        args: ["items", "f", ["a", "b", "c"], { where: { kind: "keep" }, sortBy: "rank", sortDir: "desc" }],
        expect: { ids: true },
      },
      {
        op: "listWhereIn",
        args: ["items", "f", ["a", "b", "c"], { where: { kind: "keep" }, sortBy: "rank", limit: 2, offset: 1 }],
        expect: { ids: true },
      },
    ],
  }),

  defineScenario({
    id: "store/field-name-with-nul",
    title: "a field name holding NUL is one top-level key in where, sortBy and listWhereIn",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "a", "a\u0000b": 2 }] },
      { op: "put", args: ["items", { id: "b", "a\u0000b": 1, a: 1 }] },
      { op: "list", args: ["items", { where: { "a\u0000b": 2 } }], expect: { ids: true } },
      { op: "list", args: ["items", { sortBy: "a\u0000b" }], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "a\u0000b", [1, 2]], expect: { ids: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-value-limit",
    title: "listWhereIn takes up to 10,000 values in one statement and rejects more",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "a", f: 9999 }] },
      { op: "listWhereIn", args: ["items", "f", Array.from({ length: 10_000 }, (_, i) => i)], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "f", Array.from({ length: 10_001 }, (_, i) => i)], expect: { throws: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-non-scalar-value-throws",
    title: "an object or array among the values is rejected, not treated as no match",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["items", { id: "a", f: "x" }] },
      { op: "listWhereIn", args: ["items", "f", [{ a: 1 }]], expect: { throws: true } },
      { op: "listWhereIn", args: ["items", "f", ["x", [1]]], expect: { throws: true } },
    ],
  }),

  // ── physical table naming ───────────────────────────────────────────────
  // Both names sanitize to `______` and share the 32-bit FNV hash `jqoxun`, so
  // a hash-derived table name aliases them onto one physical table. The
  // registry (`_mirk_tables`) is what keeps them apart.
  defineScenario({
    id: "store/collection-names-collide-on-hash",
    title: "two collection names that sanitize and hash identically stay independent",
    ports: ["collection"],
    steps: [
      { op: "put", args: [COLLIDING_A, { id: "a1", tag: "first" }] },
      { op: "put", args: [COLLIDING_B, { id: "b1", tag: "second" }] },
      { op: "getById", args: [COLLIDING_A, "a1"], expect: { value: true } },
      { op: "getById", args: [COLLIDING_B, "b1"], expect: { value: true } },
      { op: "getById", args: [COLLIDING_A, "b1"], expect: { value: true } },
      { op: "getById", args: [COLLIDING_B, "a1"], expect: { value: true } },
      { op: "count", args: [COLLIDING_A], expect: { value: true } },
      { op: "count", args: [COLLIDING_B], expect: { value: true } },
    ],
  }),

  // ── UTF-16 at the storage boundary ──────────────────────────────────────
  // (Integers above 2^53 cannot be pinned here: TypeScript's parser rounds the
  // literal before the generator serializes it, so the corpus would carry the
  // rounded value. The float64 clamp on Python's write path is guarded by
  // python/store/tests instead.)
  //
  // A lone surrogate is a legal JavaScript string and JSON.stringify writes it
  // as a `\ud800` escape, so it is storable as a VALUE in every backend. A port
  // whose storage encoder emits it raw cannot write it to SQLite at all.
  //
  // Raw identifiers (KV keys, record ids, collection names) and filter
  // comparands are bound as TEXT, not JSON, and better-sqlite3 replaces a lone
  // surrogate with U+FFFD on the way in while the memory backend keeps it. That
  // is a known divergence outside the corpus;
  // identifiers here are ASCII and nothing filters on the surrogate.
  defineScenario({
    id: "store/lone-surrogate-values-are-storable",
    title: "a lone surrogate survives as a KV value and inside a record field",
    ports: ["kv", "collection"],
    steps: [
      { op: "set", args: ["lone", "\udfff"] },
      { op: "get", args: ["lone"], expect: { value: true } },
      { op: "set", args: ["nested", { a: ["\ud800", { b: "x\udc00y" }] }] },
      { op: "get", args: ["nested"], expect: { value: true } },
      { op: "put", args: ["s", { id: "r", text: "x\udc00y", pair: "😀" }] },
      { op: "getById", args: ["s", "r"], expect: { value: true } },
      { op: "list", args: ["s", { where: { pair: "😀" } }], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/namespaced-store-forwards-index-and-in-queries",
    title: "a namespaced store offers ensureIndex and listWhereIn over its own collections, and a second namespace cannot see or index them",
    ports: ["kv", "collection"],
    capabilities: ["listWhereIn"],
    store: { namespace: "app", otherNamespace: "other" },
    steps: [
      { op: "ensureIndex", args: ["items", "n"], expect: { value: true } },
      { op: "ensureIndex", args: ["items", ["n", "tag"]], expect: { value: true } },
      { op: "ensureIndex", args: ["items", []], expect: { throws: true } },
      { op: "put", args: ["items", { id: "a", n: 1, tag: "x" }] },
      { op: "put", args: ["items", { id: "b", n: 2, tag: "y" }] },
      { op: "put", args: ["items", { id: "c", n: 3, tag: "x" }] },
      { op: "listWhereIn", args: ["items", "n", [1, 3]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "n", [1, 2, 3], { where: { tag: "x" }, sortBy: "n", sortDir: "desc", limit: 1 }], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "n", []], expect: { value: true } },
      { op: "list", args: ["items", { where: { n: { gte: 2 } }, sortBy: "n" }], expect: { ids: true } },
      { op: "count", args: ["items"], expect: { value: true } },
      { op: "set", args: ["key", "app value"] },
      { op: "other:ensureIndex", args: ["items", "n"], expect: { value: true } },
      { op: "other:listWhereIn", args: ["items", "n", [1, 2, 3]], expect: { ids: true } },
      { op: "other:list", args: ["items"], expect: { ids: true } },
      { op: "other:count", args: ["items"], expect: { value: true } },
      { op: "other:has", args: ["key"], expect: { value: true } },
      { op: "other:put", args: ["items", { id: "x", n: 1, tag: "x" }] },
      { op: "other:listWhereIn", args: ["items", "n", [1, 2, 3]], expect: { ids: true } },
      { op: "listWhereIn", args: ["items", "n", [1, 2, 3]], expect: { ids: true } },
      { op: "count", args: ["items"], expect: { value: true } },
      { op: "other:keys", args: [], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/refuses-identifiers-with-nul-or-a-lone-surrogate",
    title: "a key, collection name or record id with U+0000 or a lone surrogate is refused by every operation and writes nothing, while a surrogate pair and U+FFFD are ordinary and distinct",
    ports: ["kv", "collection"],
    steps: [
      { op: "set", args: ["k\u0000", 1], expect: { throws: true } },
      { op: "set", args: ["k\ud800", 1], expect: { throws: true } },
      { op: "get", args: ["k\udc00"], expect: { throws: true } },
      { op: "has", args: ["k\u0000"], expect: { throws: true } },
      { op: "delete", args: ["k\ud800"], expect: { throws: true } },
      { op: "keys", args: ["k\ud800"], expect: { throws: true } },
      { op: "put", args: ["c\u0000", { id: "a" }], expect: { throws: true } },
      { op: "list", args: ["c\ud800"], expect: { throws: true } },
      { op: "count", args: ["c\ud800"], expect: { throws: true } },
      { op: "ensureIndex", args: ["c\ud800", "f"], expect: { throws: true } },
      { op: "getById", args: ["c\ud800", "a"], expect: { throws: true } },
      { op: "remove", args: ["c\u0000", "a"], expect: { throws: true } },
      { op: "put", args: ["c", { id: "i\u0000" }], expect: { throws: true } },
      { op: "put", args: ["c", { id: "i\ud800" }], expect: { throws: true } },
      { op: "getById", args: ["c", "i\udc00"], expect: { throws: true } },
      { op: "remove", args: ["c", "i\ud800"], expect: { throws: true } },
      { op: "set", args: ["k\ufffd", "replacement"] },
      { op: "set", args: ["k😀", "pair"] },
      { op: "put", args: ["c", { id: "i\ufffd", v: "\ufffd" }] },
      { op: "put", args: ["c", { id: "i😀", v: "😀" }] },
      { op: "keys", args: [], expect: { value: true } },
      { op: "list", args: ["c", { sortBy: "v" }], expect: { ids: true } },
      { op: "list", args: ["c", { where: { v: "\ud800" } }], expect: { throws: true } },
      { op: "list", args: ["c", { where: { v: { gte: "\udc00" } } }], expect: { throws: true } },
      { op: "count", args: ["c", { where: { v: "\ud800" } }], expect: { throws: true } },
      { op: "list", args: ["c", { where: { v: "\ufffd" } }], expect: { ids: true } },
      { op: "list", args: ["c", { where: { v: "😀" } }], expect: { ids: true } },
      { op: "getById", args: ["c", "i😀"], expect: { value: true } },
    ],
  }),

  defineScenario({
    id: "store/list-where-in-refuses-unstorable-identifiers-and-filter-strings",
    title: "listWhereIn refuses a collection name with a lone surrogate and a lone surrogate among its values, and answers for U+FFFD and a surrogate pair",
    ports: ["collection"],
    capabilities: ["listWhereIn"],
    steps: [
      { op: "put", args: ["c", { id: "a", v: "\ufffd" }] },
      { op: "put", args: ["c", { id: "b", v: "😀" }] },
      { op: "listWhereIn", args: ["c\ud800", "v", ["a"]], expect: { throws: true } },
      { op: "listWhereIn", args: ["c\u0000", "v", ["a"]], expect: { throws: true } },
      { op: "listWhereIn", args: ["c", "v", ["x", "\udbff"]], expect: { throws: true } },
      { op: "listWhereIn", args: ["c", "v", ["\ufffd", "😀"]], expect: { ids: true } },
    ],
  }),
];
