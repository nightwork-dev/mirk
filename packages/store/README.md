# @mirk/store

> **The core of mirk.** Key-values, queryable collections, vectors, full-text search, and links
> between records. Build against in-memory stores with nothing installed, then run the same code
> on one SQLite file.

## Why

An app's data rarely fits one shape. Settings are key-values. Tasks are records you filter and
sort. Notes need keyword search, documents need nearest-neighbour search on embeddings, and some
records point at others. Each of those usually brings its own library, its own connection, and its
own idea of how missing values sort.

`@mirk/store` defines one small interface (a _port_) for each of those jobs, and ships two kinds of
implementation for them:

- **In-memory stores** that need nothing installed. Use them in tests, in the browser, and while
  you design.
- **SQLite source adapters**. A source adapter opens one database connection and gives you every
  capability on it, so one transaction can cover a key-value write, a record, and a search index
  entry.

Both kinds follow the same rules, and a shared set of test scenarios checks that they do. Code that
takes the interface runs on either.

## A first look

On Node 24 or later, the built-in `node:sqlite` adapter needs no extra package:

```ts
import { NodeSqliteAdapter } from "@mirk/store/node-sqlite";

const db = new NodeSqliteAdapter({ path: "app.db" });

// Key-values
db.kv.set("settings", { theme: "dark" });
db.kv.get("settings"); // { theme: "dark" }

// Collections: records keyed by `id`, filtered and sorted
db.kv.put("tasks", { id: "t1", title: "Send invoice", status: "open", due: "2026-11-01" });
db.kv.put("tasks", { id: "t2", title: "Pay deposit", status: "open", due: "2026-10-30" });
db.kv.list("tasks", { where: { status: "open" }, sortBy: "due" }); // t2, then t1

// Full-text search, BM25-ranked
db.search.index("notes", { id: "n1", fields: { title: "Invoice", body: "Send the October invoice" } });
db.search.search("notes", "invoice"); // [{ id: "n1", ... }]

// Vector search, ranked by exact cosine
db.vector.ensureSpace("text", { dimensions: 3 });
db.vector.upsert("docs", { id: "a", vectors: { text: new Float32Array([1, 0, 0]) } });
db.vector.search("docs", { space: "text", vector: new Float32Array([1, 0.1, 0]) }, { topK: 5 }); // [{ id: "a", ... }]

// One transaction across all of it
db.transaction(() => {
  db.kv.put("tasks", { id: "t3", title: "Book venue", status: "open", due: "2026-11-05" });
  db.search.index("notes", { id: "n2", fields: { title: "Venue", body: "Book the venue" } });
});

db.close();
```

Write your code against the interface, and the same function runs on the in-memory store in tests
and on the SQLite file in the app:

```ts
import { InMemoryKv, toAsync, type SyncStore } from "@mirk/store/kv";

function openTasks(store: SyncStore) {
  return store.list("tasks", { where: { status: "open" }, sortBy: "due" });
}

const memory = new InMemoryKv();
memory.put("tasks", { id: "t1", title: "Send invoice", status: "open", due: "2026-11-01" });
openTasks(memory); // [{ id: "t1", ... }]

// The same store with the Promise-returning interface remote backends use
await toAsync(memory).get("settings"); // null
```

## Install

```bash
npm install @mirk/store
# Only for @mirk/store/sqlite (better-sqlite3 11, 12, or 13):
npm install better-sqlite3
```

ESM only: the package has `import` entry points and no CommonJS build. Supported Node releases are
22.23.4+, 24.22.1+, and 26.12.1+. `@mirk/store/node-sqlite` needs Node 24 or later, because it uses
`node:sqlite`. better-sqlite3 is an optional peer, needed only by `@mirk/store/sqlite` and the
SQLite coordinator.

## What is in the package

Each capability is its own import, so you load only what you use.

<p align="center">
  <img src="https://raw.githubusercontent.com/nightwork-dev/mirk/main/docs/diagrams/code-split.svg" alt="The interface subpaths such as @mirk/store/kv and /vector have no native dependencies; @mirk/store/node-sqlite uses Node's built-in SQLite; only @mirk/store/sqlite needs a native optional peer, better-sqlite3. The optional @mirk/store/sqlite-vec engine with @mirk/sqlite-vec-native adds native vector search to either adapter." width="900" />
</p>

| Import                     | What it gives you                                                                                                                                | Native deps                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| `@mirk/store`              | the interfaces, their in-memory references, `toAsync` / `toAsyncSearch` / `toAsyncLog`, `namespaceStore` / `namespaceAsyncStore`, the `AsyncStoreTransactions` contract, graph contract types, cosine helpers | none |
| `@mirk/store/kv`           | the `SyncStore` interface (key-values and collections), `InMemoryKv`, `toAsync`, `sortAndPageStoreItems`                                         | none                        |
| `@mirk/store/atomic`       | optional versioned reads, declarative atomic mutations, idempotent receipts, canonical request digests, and capability checks                    | none                        |
| `@mirk/store/transaction`  | `createMemoryTransactions` and `AsyncTransactionCoordinator`, the shared transaction implementation                                       | `node:async_hooks`          |
| `@mirk/store/vector`       | the `VectorStore` interface, `InMemoryVectorStore`, cosine helpers, `compareCodePoints`                                                          | none                        |
| `@mirk/store/search`       | the `SearchStore` / `AsyncSearchStore` interfaces, `InMemorySearchStore`, `toAsyncSearch`, BM25-style keyword search                             | none                        |
| `@mirk/store/log`          | the `LogStore` / `AsyncLogStore` interfaces, `InMemoryLogStore`, `toAsyncLog`: an append-only log of JSON records in per-stream sequence  | none                        |
| `@mirk/store/graph`        | graph helpers over collections (`neighbors`, `traverse`, `traverseFrontierBatched`) plus `AsyncGraphTraversal` for native graph adapters         | none                        |
| `@mirk/store/sql`          | SQL adapter contract types                                                                                                                       | none                        |
| `@mirk/store/encrypted`    | WebCrypto AES-256-GCM encrypted record envelopes for caller-owned vault keys                                                                     | none                        |
| `@mirk/store/coordination/core` | async lease contracts, guard errors, and the system clock | none |
| `@mirk/store/coordination/memory` | explicitly shared in-memory lease state | none |
| `@mirk/store/coordination/sqlite` | durable SQLite leases for cooperating processes | `better-sqlite3` (peer) |
| `@mirk/store/sqlite`       | `SqliteAdapter`, the SQLite source adapter on better-sqlite3: one connection with `.kv`, `.vector`, `.search`, and `.log`                        | `better-sqlite3` (peer)     |
| `@mirk/store/node-sqlite`  | `NodeSqliteAdapter`, the same facets and file schema on Node's built-in `node:sqlite` `DatabaseSync`                                             | Node.js 24+ (`node:sqlite`) |
| `@mirk/store/sqlite-vec`   | `sqliteVecEngine()`, the optional native vector engine for both SQLite adapters | `@mirk/sqlite-vec-native` (optional peer) |
| `@mirk/store/coordination` | deprecated: the core contracts plus the SQLite coordinator; use `/coordination/core` or `/coordination/sqlite` | `better-sqlite3` (peer) |

Source adapters are reached **only** through their own subpath (`/sqlite` or `/node-sqlite`). The
root and the interface subpaths never re-export them, so importing `@mirk/store`, `/kv`,
`/vector`, `/search`, `/log`, or `/graph` never pulls a native binding into a bundle.

## How stores behave

These rules hold for the in-memory reference and both SQLite adapters. A shared set of conformance
scenarios checks them in both TypeScript and Python. `@mirk/store-indexeddb` replays the store
scenarios in a real browser. The artifact and Markdown targets use their own backend rows in the
same corpus. PostgreSQL, libSQL, and SurrealDB are separate adapters; their package READMEs
describe any behaviour outside these rules.

- `get` returns `null` both for a missing key and for a stored `null`. `has` is the only existence
  test.
- `keys()` returns keys in code point order, not insertion order.
- Unsorted `list()` returns records in insertion order.
- A dotted `where` field such as `"a.b"` is one literal top-level key, never a nested path. A JSON
  scalar matches exactly. `where: { v: null }` matches a stored `null`, never a missing field.
- A `where` value made only of `gt`, `gte`, `lt` and `lte` bounds is a range:
  `where: { seenAt: { gte: since } }`. A number bound matches only numbers. A string bound matches
  only strings, compared by Unicode code point. `null` and missing never match a range, and bounds
  of both kinds match nothing. A bound that is not a finite number or a string throws
  `StoreFilterError` with code `invalid-range-bound`; any other object or array value throws code
  `non-scalar-filter`.
- A `NaN` or infinite number in `where` or `listWhereIn` throws `StoreFilterError` with code
  `non-finite-number`. A field name may hold any character, including `"`, `\` and NUL.
- Sorted results put `null` and missing values last, in both ascending and descending order. `0` is
  a value and sorts before `null`. Strings sort by Unicode code point, and equal values keep their
  input order.
- `offset` and `limit` apply after sorting. Fractional values truncate toward zero, a negative
  offset has no effect, and a negative limit returns no rows.

Adapters that filter collection rows in their own backend can call
`sortAndPageStoreItems(items, filter)` from `@mirk/store/kv` to apply the same sort and paging
rules locally.

### Collections

A `SyncStore` is also a small document store. Records are keyed by `id`:

```ts
const kv = new InMemoryKv();
kv.put("posts", { id: "p1", title: "Hello", pinned: true });
kv.getById("posts", "p1"); // { id: "p1", title: "Hello", pinned: true }
kv.list("posts", { where: { pinned: true }, sortBy: "title", limit: 10 });
kv.list("posts", { where: { publishedAt: { gte: "2026-10-01" } } });
kv.count("posts"); // 1
kv.remove("posts", "p1");
kv.keys("user:"); // key-value keys starting with "user:", in code point order
```

### Identifiers

A key, a collection name, a record id and a namespace name must not contain U+0000 or a lone
surrogate. Every store refuses one with `StoreFilterError` (code `invalid-identifier`; a namespace
throws `NamespaceError` with `invalid-namespace`, an atomic request is rejected as
`invalid-request`, and the Markdown store throws `MarkdownStoreError` with `invalid-record-id`).
The refusal comes before any write, on every backend and in both languages, for every operation
that names the identifier, reads included. A lone surrogate in a `where`, range or `listWhereIn`
string is refused too (`invalid-filter-string`), because it can never match what was stored.

The reason: the SQLite drivers turn a lone surrogate into U+FFFD when they bind it, so two
different identifiers became one row, and PostgreSQL text holds no U+0000. A surrogate pair and
U+FFFD are ordinary and stay distinct. Values inside records are not identifiers: a lone surrogate
in a record's string is kept as it was written (see `docs/format.md`).

The in-memory store and the IndexedDB adapter used to accept such identifiers and now refuse them,
so code that runs on memory in tests behaves as it will on SQLite or PostgreSQL.

**Before you upgrade from 0.16 or earlier,** check for U+0000 in stored identifiers, for example keys
built with `${a}\u0000${b}`. SQLite stored those correctly. After the upgrade such a record still
appears in `keys("")` and `list()`, but no store operation can read it by key, replace it or delete
it, and a collection whose name holds U+0000 cannot be listed at all. Rewrite those identifiers with
the old release first.

A file written before this check holds U+FFFD where the driver replaced a surrogate; it reads as
before, under the replaced identifier. A browser database that holds a lone-surrogate identifier
still lists it through `list()` and `keys()` and exports it, but `get`, `has` and `remove` by that
identifier are refused. The log, search and vector ports apply the same rule to stream names only
(see below); their ids and collection names are not checked yet.

### Declared indexes

`kv.ensureIndex(collection, field)` declares that queries filter or sort on `field`. Call it on
every start; it is idempotent and changes no query's result. The SQLite, libSQL and PostgreSQL
adapters create a real index that serves equality, `listWhereIn`, ranges and (on SQLite and libSQL)
`sortBy` on that field. The in-memory reference, IndexedDB and Surreal accept the call and do
nothing, so portable code can always make it.

```ts
for (const field of ["customerId", "placedAt"]) kv.ensureIndex("orders", field);
kv.list("orders", { where: { placedAt: { gte: since } } });
```

When queries filter on several fields together, pass them as a list. That declares one index over
those fields, in that order:

```ts
kv.ensureIndex("orders", ["customerId", "status", "placedAt"]);
kv.list("orders", { where: { customerId: "c7", status: "open" }, sortBy: "placedAt" });
```

The index serves a `where` on its leading fields: `customerId`, or `customerId` and `status`, but
not `status` alone. Put the fields you test for equality first; on SQLite and libSQL a range or
`sortBy` on the next field also uses the index. A one-field list is the same index as the field
alone, and an empty list throws `StoreFilterError` with code `invalid-index-fields`. The capability
is typed as `SyncStoreIndexes` and `AsyncStoreIndexes`, and `toAsync` lifts it.

### Namespaces

`namespaceStore()` binds one logical store onto a shared backing, so callers never build key or
collection prefixes themselves:

```ts
import { namespaceStore } from "@mirk/store";

const projects = namespaceStore(kv, "app.projects.v1");
const workspaces = namespaceStore(kv, "app.workspaces.v1");
```

A namespace is a logical partition, not a path, file, table, or connection. Many namespaces share
one physical store. `namespaceStore()` wraps a `SyncStore` (and so the collection-backed graph
edges in it): keys, collection names, `keys()` prefix scans, and atomic targets, versions, and
idempotency receipts cannot see or reach another namespace. The name must be non-empty and must
not contain U+001F. `namespaceAsyncStore()` is the same binding over an `AsyncStore`, with the same
physical keys and version tokens.

A binding offers each optional capability the store underneath has, over its own collections:
`listWhereIn`, `ensureIndex` and atomic mutation. An index declared through a namespace is built on
that namespace's collection, so its queries use it. `pruneExpiredReceipts` is not offered, because
it prunes receipts for the whole backing store, and `transaction` and `afterCommit` stay on the
adapter that owns the connection. Vector and search facets are not wrapped by `namespaceStore()`; partition them
by collection name. Use separate physical databases when the data has different trust, retention,
backup, or lifecycle needs.

## Vector search

Vectors live in named **spaces**. Each space has fixed dimensions, so one document can hold, for
example, a text embedding and an image embedding of different sizes. Declare a space once, then
write documents and search one space at a time:

```ts
import { InMemoryVectorStore } from "@mirk/store/vector";

const vectors = new InMemoryVectorStore();
vectors.ensureSpace("text", { dimensions: 3 });
vectors.upsert("docs", {
  id: "a",
  vectors: { text: new Float32Array([1, 0, 0]) },
  metadata: { lang: "en" },
});
vectors.search(
  "docs",
  { space: "text", vector: new Float32Array([1, 0.1, 0]) },
  { topK: 5, where: { lang: "en" } },
); // [{ id: "a", score: 0.995…, metadata: { lang: "en" } }]
```

- **Spaces.** A `Vector` is a `Float32Array`. Space names are non-empty and dimensions are positive
  integers. A space never changes: declaring it again with the same dimensions does nothing, and
  with other dimensions throws `space-definition-conflict`. `listSpaces()` returns every space in
  code point order of name.
- **Documents.** A document is `{ id, vectors, metadata? }`. Its `vectors` map names at least one
  declared space and may leave others out. `upsert` replaces the whole document, so a space you
  leave out is removed. `upsertMany` writes a batch all or nothing. `get` returns every vector,
  `count` counts documents, and `remove` deletes a document with all its vectors.
- **Search.** `search(collection, { space, vector }, options)` ranks by exact cosine similarity.
  `where` and `whereNot` filter on metadata before ranking, `minScore` is inclusive, and equal
  scores are ordered by id. An unknown space throws `unknown-space`. A stored vector that is all
  zeros or holds a non-finite number stays readable but never matches.
- **Separate from key-values.** A vector document and a collection record with the same collection
  and id are different records. Use the adapter's `transaction()` when both must change together.

The SQLite adapters compute cosine in JavaScript, summing in float64 over the float32 values, and
report `meta.engine: "javascript"`. For search inside SQLite, install the optional
[`@mirk/sqlite-vec-native`](../sqlite-vec-native) package and pass its engine:

```ts
import { NodeSqliteAdapter } from "@mirk/store/node-sqlite";
import { sqliteVecEngine } from "@mirk/store/sqlite-vec";

const db = new NodeSqliteAdapter({ path: "vectors.db", vectorEngine: sqliteVecEngine() });
```

The native engine returns the same results (exact cosine, the same filters and order), runs the
ranking on the adapter's connection, and reports `meta.accelerated: true`. "Accelerated" means
native code, not an approximate index. If the package is not installed, or its binary is missing
or built for another platform, the adapter uses the JavaScript engine and reports
`accelerated: false`. A malformed binary, a version mismatch or a failed native query throws
`SqliteVecError` instead of falling back. The same file opens with either engine. The native
package compiles when installed and needs a C compiler; it has been tested on macOS arm64.

## Full-text search

`SearchStore` indexes documents by `id` and returns BM25-ranked keyword matches. Use `text` for one
field, or `fields` for named fields that you can weight at query time:

```ts
import { InMemorySearchStore, toAsyncSearch } from "@mirk/store/search";

const search = new InMemorySearchStore();
search.index("pages", { id: "a", fields: { title: "Opal guide", body: "plain body" } });
search.index("pages", { id: "b", fields: { title: "plain title", body: "Opal guide" } });
search.search("pages", "opal", { fieldWeights: { title: 4, body: 1 } }); // [a, b]

const asyncSearch = toAsyncSearch(search);
await asyncSearch.search("pages", "opal");
```

The first document indexed into a collection fixes its field names; later documents must use the
same ones. `text` and `fields: { text }` are the same single-field schema, kept for backwards
compatibility. Remote search backends implement `AsyncSearchStore` directly; local sync backends
are lifted with `toAsyncSearch`.

PostgreSQL has its own search facet, [`@mirk/store-postgres/search`](../store-postgres#full-text-search),
which replays the same scenarios. Adapter authors can reuse the document and weight checks that every
backend shares: `normalizeSearchDocument`, `assertSameSearchFields`, `assertValidFieldWeightValues`
and `fieldWeightsFor`, exported from `@mirk/store/search`.

## Append-only log

`LogStore` keeps immutable JSON records in named streams, numbered from 1 with no gaps. Use it for
history, audit trails and change feeds that a reader works through and resumes later.

```ts
import { InMemoryLogStore, toAsyncLog, type LogCursor } from "@mirk/store/log";

const log = new InMemoryLogStore();
log.append("deliveries", { id: "d1" }); // 1
log.append("deliveries", { id: "d2" }); // 2
const first = log.list("deliveries", { limit: 1 })[0]!;
// first: { generation: 1, sequence: 1, record: { id: "d1" } }
log.list("deliveries", { after: first, limit: 100 }); // d2
log.lastCursor("deliveries"); // { generation: 1, sequence: 2 }
await toAsyncLog(log).append("deliveries", { id: "d3" }); // 3
```

To replay a stream, omit `after`. To resume, keep the last entry you handled as a `LogCursor`
(`{ generation, sequence }`) and pass it as `after`. A bare number is refused. `lastCursor(stream)`
returns the current end of the stream, or `null` when the stream does not exist, and
`lastSequence(stream)` returns its number (0 for an absent stream). `get(stream, sequence)` reads
one entry.

The in-memory log, both SQLite adapters, the libSQL and PostgreSQL adapters and the Python port
make the same guarantees:

- **No gaps.** Each stream starts at 1. A failed append uses no number, and a record commits
  together with its number.
- **Generations.** `deleteStream(stream)` removes the stream and every entry, and returns whether
  it existed. The next append starts again at 1 under a new `generation`, so a cursor from before
  the deletion throws `LogInputError` with code `stale-cursor` instead of reading the wrong
  entries. Generations are never reused.
- **Inside transactions.** An entry or cursor returned inside a transaction that has not committed
  can be rolled back, and its number reused. Save a cursor only after the commit.
- **Stream names.** A name is a non-empty string without U+0000 or a lone surrogate. Every
  operation on every backend, in both languages, refuses one with `LogInputError` (`invalid-stream`).
  PostgreSQL text holds no U+0000, and the SQLite and PostgreSQL drivers turn a lone surrogate into
  U+FFFD, which would make two names one. The in-memory log used to accept such names; it now
  refuses them like the others, so a name that works on one backend works on all.
- **Strict JSON.** Records follow the same rules as atomic writes: non-finite numbers, `undefined`,
  class instances, sparse arrays, functions and cycles throw `invalid-record` and write nothing.
  Reads return a fresh copy. A lone surrogate inside a record's string or key is kept as it was
  appended, on every backend.

The log stores records; it does not deliver them. It has no consumer acknowledgements, trimming or
wake-up. Deleting an application record never deletes its log stream, so delete both together
when you need to.

On SQLite, a transaction that reads and then appends must take the write lock before its first
read, with `"immediate"`:

```ts
const appended = db.transaction(() => {
  const cursor = db.kv.get<LogCursor>("cursor:mailer") ?? undefined;
  const batch = db.log.list("deliveries", { after: cursor, limit: 100 });
  for (const entry of batch) db.log.append("sent", { delivery: entry.sequence });
  db.kv.set("cursor:mailer", batch.at(-1) ?? cursor);
  return batch.length;
}, "immediate");
```

A deferred transaction that read before another writer committed cannot become a writer. Its
append throws `AtomicMutationBackendError` with `unavailable` and `retryable: true`; retry the
whole transaction. Outside a transaction, each append and deletion uses its own immediate
transaction, and async transactions always begin immediate. `InMemoryLogStore.transaction(work)`
gives the same rollback in memory.

`@mirk/store-libsql` and `@mirk/store-postgres` implement the log as `adapter.log` (see their
READMEs). `@mirk/store-indexeddb` does not implement it.

## Graph helpers

`@mirk/store/graph` stores links (edges) as ordinary collection records with `id`, `from`, `to`,
and `type`, and walks them through the collection interface. Which edges count is your decision,
expressed as a `StoreFilter`. Remote adapters with a real graph engine can implement
`AsyncGraphTraversal`; `traverse()` and `traverseFrontierBatched()` use that native path only for
collections where `canTraverseGraph(collection)` is true. Otherwise `traverseFrontierBatched()`
uses `listWhereIn` when the store has it, and falls back to loading the edges once.

```ts
import { traverse } from "@mirk/store/graph";

kv.put("edges", { id: "e1", from: "node:a", to: "node:b", type: "knows" });
kv.put("edges", { id: "e2", from: "node:b", to: "node:c", type: "knows" });

const hits = await traverse(toAsync(kv), "edges", {
  start: "node:a",
  depth: 2,
  direction: "out",
});
hits.nodes; // ["node:b", "node:c"]: the nodes reached, not including the start node
```

## The SQLite adapters

`SqliteAdapter` (`@mirk/store/sqlite`, on better-sqlite3) and `NodeSqliteAdapter`
(`@mirk/store/node-sqlite`, on `node:sqlite`) are the same adapter on two drivers. Each opens one
database and exposes `.kv` (`SyncStore`), `.vector` (`VectorStore`), `.search` (`SearchStore`), and
`.log` (`LogStore`) over that one connection. They have the same facets, transaction modes, and
schema, and each can reopen files the other wrote.

<p align="center">
  <img src="https://raw.githubusercontent.com/nightwork-dev/mirk/main/docs/diagrams/source-adapter.svg" alt="SqliteAdapter and NodeSqliteAdapter are one SQLite connection, on better-sqlite3 or Node's built-in node:sqlite. The .kv, .vector, .search and .log facets all ride that connection, so one transaction covers every facet. The in-memory stores implement the same interfaces with no native code." width="820" />
</p>

```ts
import { SqliteAdapter } from "@mirk/store/sqlite";

const db = new SqliteAdapter({ path: "data.db" });

db.kv.set("user:1", { name: "Ada" });
db.search.index("pages", { id: "intro", fields: { title: "Intro", body: "hello world" } });
db.search.search("pages", "hello", { fieldWeights: { title: 4, body: 1 } });

const embedding = new Float32Array(768); // your real embedding here
db.vector.ensureSpace("text", { dimensions: 768 });
db.vector.upsert("docs", { id: "a", vectors: { text: embedding } });
db.vector.search("docs", { space: "text", vector: embedding }, { topK: 10 }); // ranked by cosine

db.transaction(() => {
  db.kv.set("orders:next", 42);
  db.kv.put("audit", { id: "42", event: "allocated" });
}, "immediate");

db.close();
```

To own connection setup yourself, pass an open connection as `db`: a better-sqlite3 `Database` to
`SqliteAdapter`, or a `node:sqlite` `DatabaseSync` to `NodeSqliteAdapter`.

### Options

Both adapters take the same options; only the type of `db` differs.

| Option            | Type                            | Notes                                                                                                                                                          |
| ----------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`            | `string`                        | Database file path, or `":memory:"`.                                                                                                                           |
| `db`              | `Database` / `DatabaseSync`     | Reuse an existing connection instead of opening one.                                                                                                           |
| `namespace` | `string` | Vector namespace; defaults to `"default"`. Space definitions and documents are isolated per namespace. KV/search/log keep their own existing names. |
| `vectorEngine` | `SqliteVectorEngine` | Optional native search engine on the same connection. |
| `busyTimeoutMs`   | `number`                        | Bounded wait for another SQLite writer. Defaults to 30 seconds; accepts `0` through `2_147_483_647` ms, and applies to owned and caller-supplied connections. |
| `atomicLimits`    | `Partial<AtomicMutationLimits>` | Override the in-process atomic request limits (see [Request limits](#request-limits)).                                                                        |
| `versionIdentity` | `string`                        | Prefix for atomic version tokens, written once when the file is first set up; a file that already has one keeps it. Defaults to a random UUID.                 |
| `receiptRetentionMs` | `number`                     | How long an idempotency receipt is kept. Off by default: receipts are kept forever. See [Receipt expiry](#receipt-expiry).                                    |
| `now`             | `() => number`                  | The clock, in milliseconds since the epoch, that stamps and expires receipts. Defaults to `Date.now`.                                                         |
| `refreshStatisticsAfterChanges` | `number`          | Rows this connection may change before Mirk refreshes query statistics. Defaults to 1,000; `0` turns automatic refreshes off. See [Query statistics](#query-statistics). |

Every connection the adapter opens or receives is switched to WAL mode with foreign keys on.

### Transactions

`transaction(work, mode?)` runs synchronous facet operations atomically on the adapter's
connection. Modes are `deferred` (the default), `immediate`, and `exclusive`. The callback must not
do asynchronous or external work. A callback that returns a Promise or other thenable is rejected,
and its synchronous writes are rolled back. This helper is SQLite-only; the portable contract is
[`mutateAtomically`](#atomic-mutations).

### Awaitable access

`asyncKv` is the same store as `.kv`, awaitable, with versioned reads and atomic mutations.
`asyncLog` is the same log as `.log`, awaitable.
`asyncTransaction(work)` and `afterCommit(notify)` implement the portable
[async transaction contract](#async-transactions) over this connection with `BEGIN IMMEDIATE`.

```ts
await sqlite.asyncTransaction(async () => {
  await sqlite.asyncKv.put("jobs", { id: "job-1", state: "leased" });
  await sqlite.asyncKv.set("workspace", nextState);
  sqlite.afterCommit(() => wakeWorkers());
});
```

SQLite has one writer, so awaitable work is serialized per database file across every adapter in
the process: `asyncKv` and `asyncLog` calls and transactions queue behind an open transaction. While asynchronous
work owns the file, the synchronous facets and `transaction()` throw `SqliteAdapterError` with code
`async-operation-active` unless they are called from inside that transaction, and opening another
adapter on the file throws the same error. Open adapters before starting asynchronous work, and
do not await a second handle on the same file inside a transaction: it waits for the transaction
that is waiting for it. Across processes, use a single writer process, or
[`@mirk/store-postgres`](../store-postgres).

### Several processes, one file

SQLite runs one write transaction at a time. Several processes may open the same file: WAL lets
readers continue while one process writes, the busy timeout turns a collision into a bounded wait,
and a wait that runs out surfaces as `SQLITE_BUSY` (or `AtomicMutationBackendError` from an atomic
batch), never as lost data. Keep write transactions short and free of network or application
callbacks, and bound your own retries. This suits a modest number of cooperating processes. For
sustained concurrent writers, use [`@mirk/store-postgres`](../store-postgres). For critical sections
that must await external IO, use [async coordination](#async-coordination).

Both SQLite adapters are synchronous, so a query holds its thread until it finishes. In a server,
one slow query delays every request on that thread. Measured on 300,000 records, a 75 ms scan every
400 ms pushed other reads' worst wait to 84 ms. Readers on other connections are not delayed: open
a second adapter on the same file in a worker thread, or in another process, for slow reads such as
large lists and totals. With the scan in a worker thread, the main thread's worst wait was 1.4 ms;
four reader processes beside a writer and a scanning process kept their worst wait at 5 ms. Each
adapter has its own connection, and WAL lets all of them read while one writes.

### Inspection, checkpoints, and backups

`inspect()` is read-only and does not run a checkpoint:

```ts
const state = db.inspect();
// state.journalMode, state.busyTimeoutMs, state.pageCount, state.walFileSizeBytes
```

The result leaves out the database path unless you ask for it with
`db.inspect({ debugPaths: true })`, for local diagnostics.

WAL maintenance is explicit. Call `checkpoint()` with `passive`, `restart`, or `truncate`; it
returns `{ busy, logFrames, checkpointedFrames }`:

```ts
const checkpoint = db.checkpoint("passive");
```

Mirk adds no checkpoint policy of its own. SQLite's default auto-checkpoint (every 1000 WAL pages,
reported by `inspect()` as `walAutocheckpointPages`) still runs during ordinary writes. Call
`checkpoint()` when you need a specific mode or timing.

To back up a live database, take a consistent SQLite snapshot (better-sqlite3's `db.backup()` or
`VACUUM INTO`), or stop the writers first. Copying the main file without its WAL is not a backup.
Migration can request a pre-upgrade snapshot with `backupPath`; ordinary backup and restore remain connection-level operations.

### Migration policy

Both local adapters accept `migration: "auto" | "explicit" | "refuse"` (default `auto`),
`backupPath?: string`, and `legacyVectorSpace?: string` (default `default`). An ordinary open
with `explicit` rejects an older file with `migration-required`; `refuse` rejects it with
`migration-refused`. New files initialize normally under all policies. Unsupported future and
malformed formats always fail. Read-only connections never migrate.

Use `SqliteAdapter.migrate(options)` or `NodeSqliteAdapter.migrate(options)` to migrate without
opening application facets. The result is `{ fromVersion, toVersion, changed, backupPath? }`;
`fromVersion` is null for unversioned/new files. Explicit invocation accepts policy `explicit`,
but honors `refuse`; change a refusal pin deliberately before migration. Current files return
`changed: false`, and do not create a backup or rename spaces.

Commit caller-owned transactions before requesting an upgrade backup; a second connection cannot
snapshot their uncommitted state.

`backupPath` applies only to an actual upgrade of a local file. The source holds its SQLite writer
lock while a separate read-only connection runs `VACUUM INTO`, so the snapshot includes committed
WAL data and no competing writer can change the preimage before migration. An existing destination,
unavailable directory, or snapshot failure raises `backup-failed` and prevents the upgrade. The
destination is never overwritten. The copy is written beside it as `<backupPath>.<uuid>.partial`
and takes the final name only when it is complete. A process killed during the copy can leave that
`.partial` file and its `-journal`; delete both and run the upgrade again. In-memory sources cannot
create a migration backup (`unsupported-backup`). A snapshot remains available if a later migration
step rolls back.

`legacyVectorSpace` selects the old single-vector data's new name inside namespace `default`.
The name must be nonempty. Existing named spaces are unchanged. Conflicting destination definitions
or document identities abort the whole upgrade; migration never merges or discards records.
Format 3 log streams receive generations in SQLite BINARY stream order, preserving sequences and
records. Existing old receipt tables gain their missing `created_at` column before format 4 is
stamped; a format 4 file missing that canonical column is malformed.

Before a format upgrade, quiesce existing clients and reopen them afterward. Existing handles
can retain cached schema across a migration. Concurrent openers running the current release are
tested; hot cross-version clients are outside this guarantee.

### `listWhereIn`

`kv.listWhereIn(collection, field, values, filter?)` is one statement. Strings and numbers become
`json_extract(data, '$."field"') IN (?, …)`, with a `json_type` check that keeps a stored boolean
from matching `1` or `0`. A boolean or `null` value adds its own term on the same expression. A
string never matches a number. `null` matches a stored `null` and never a missing field. The libSQL
adapter uses the same SQL. One call takes at most `MAX_IN_VALUES` (10,000) values on every backend;
more throw `StoreFilterError` with code `too-many-in-values`. Split a longer list yourself: each
call stays one statement.

### Indexes and query plans

`ensureIndex(collection, field)` runs
`CREATE INDEX IF NOT EXISTS ix_<table>_<hex of field> ON <table> (json_extract(data, '$."field"'))`
on the collection's table. The hex is of the UTF-8 of the path label, which is the field itself
unless the field needs JSON escapes. The Python adapter derives the same name and the same path,
so either language sees and uses the other's index. Every `where` term, `listWhereIn` and `sortBy` write the JSON path into
the SQL text, not as a bound parameter, so the index matches. `jsonPathLiteral` in
`@mirk/store/sql` returns that literal. With the index, `EXPLAIN QUERY PLAN` shows `SEARCH … USING
INDEX` for equality, `listWhereIn` and ranges, and `SCAN … USING INDEX` for `sortBy`. Sorting puts
missing values last with `NULLS LAST`. A range term carries an `unlikely()` hint, because without
statistics SQLite would otherwise scan the table in insertion order to skip a sort.

An index over several fields is `ix_<table>_<hex>x<hex>…`, one hex label per field joined by `x`,
with one `json_extract` column per field.

### Query statistics

SQLite picks an index from statistics stored in the file. The adapters keep those statistics fresh
by themselves with SQLite's `PRAGMA optimize`: when the adapter opens, after `ensureIndex`, after
every 1,000 changed rows, and when it closes. SQLite analyzes only the tables that need it and
limits the work, and an automatic refresh that would wait for another writer is skipped and tried
at the next trigger. You do not need to call anything.

- `adapter.refreshStatistics()` refreshes now, waits for the write lock like any write, and returns
  a report. Call it after a bulk import that must be fast at once.
- `adapter.lastStatisticsRefresh` reports the last refresh: why it ran (`open`, `index`, `writes`,
  `close` or `request`), which tables it analyzed, how long it took, or why it was skipped.
- The `refreshStatisticsAfterChanges` option sets the row count; `0` turns the automatic refresh
  off.

On an engine older than SQLite 3.46 the adapter runs a bounded `ANALYZE` on the tables that need it
instead. Node's built-in SQLite and better-sqlite3 13 are newer than that.

## Atomic mutations

Sometimes several writes must happen together, and only if the data is still what you read. The
classic case is "create this counter only if it does not exist yet", or "move this record only if
nobody changed it since I looked". `@mirk/store/atomic` adds versioned reads and a bounded,
declarative mutation batch for that, without changing the base `SyncStore` or `AsyncStore`
interfaces.

The in-memory reference, the `.kv` facet of both SQLite adapters, `@mirk/store-indexeddb`,
`@mirk/store-postgres`, and `@mirk/store-libsql` implement it. Check for it with
`supportsAtomicMutation` (or `supportsAsyncAtomicMutation` after `toAsync`). Stores that do not
implement it, including the SurrealDB adapter today, are still valid stores; do not emulate
atomicity with sequential writes.

```ts
import { InMemoryKv, supportsAtomicMutation } from "@mirk/store";

const counters = new InMemoryKv();
if (supportsAtomicMutation(counters)) {
  const result = counters.mutateAtomically({
    conditions: [{ target: { kind: "key", key: "counter" }, expected: "missing" }],
    operations: [{ op: "set", key: "counter", value: 1 }],
    idempotency: { key: "initialize-counter", outcome: { accepted: true } },
  });
  result.status; // "applied"; a retry with the same key and request returns "replayed"
}
```

Conditions are checked at one decision point, and an applied batch returns one opaque version per
operation target. The contract:

- **Operations** are `set` / `delete` on keys and `put` / `remove` on collection records. The whole
  batch commits, or none of it does. Search, vector, filesystem, network, and application callbacks
  cannot be part of a batch.
- **Conditions** are `expected: "missing"`, `"present"`, or `"version"` (with a version from
  `getVersioned(target)`). They are sorted canonically (key targets before record targets, then by
  code point), and a `conflict` result reports the first failing one in that order.
- **Versions** are opaque tokens compared for equality only. Every successful write issues a fresh
  version, even when the value is unchanged. Deleting and recreating a target never revives an old
  version, and a version from one namespace is invalid in another. `delete` and `remove` report
  `version: null`. A stale version is a `conflict`, not an instruction to retry.
- **Validation** happens before the decision point. Duplicate targets, repeated conditions, empty
  batches, non-JSON values (`undefined`, non-finite numbers, `bigint`, cycles, class instances), and
  exceeded limits throw `AtomicMutationRejectedError` with a `code`, never a partial write.
- **Idempotency** is optional and per namespace. The store computes `requestDigest` (SHA-256 over
  canonical JSON of the conditions, operations, and outcome). The receipt commits atomically with
  an applied mutation; a `conflict` does not reserve the key. Repeating the key with the same
  request returns `replayed` with the original versions and outcome; a different request returns
  `idempotency-conflict`. By default receipts never expire; see [Receipt expiry](#receipt-expiry).
  Receipts are durable in SQLite. Ordinary writes are not idempotent.
- **Failures:** `AtomicMutationBackendError` means the failure happened before any possible commit,
  and says whether it is `retryable`. `AtomicMutationIndeterminateError` means the commit may have
  happened; recover with `retry-with-same-key` or `manual-reconciliation`, as it says. Adapters
  never retry an indeterminate mutation for you.

`namespaceStore()` keeps the capability, and binds targets, versions, and receipt keys to the
namespace. One batch cannot span namespaces.

### Your own record types

`JsonValue` has an index signature, so an `interface` is not assignable to it even when every field
is JSON. Build operations with `atomicSet` and `atomicPut` instead of casting. They accept any
type whose parts are all JSON, optional fields included, and refuse at compile time a function, a
method, a `Date`, a `Map`, a symbol, a `bigint`, a required field that may be `undefined`, and a
field typed `unknown`. `jsonValue` does the same for an outcome.

```ts
import { atomicPut, atomicSet, jsonValue, type SyncAtomicStore } from "@mirk/store";

interface Grant { accountId: string; access: ("read" | "write")[]; note?: string }

function grant(store: SyncAtomicStore, key: string, value: Grant) {
  return store.mutateAtomically({
    operations: [atomicSet(key, value)],
    idempotency: { key: `grant:${key}`, outcome: jsonValue(value) },
  });
}
```

`SyncAtomicStore` is `SyncStore & SyncAtomicMutationStore`, and `AsyncAtomicStore` is
`AsyncStore & AsyncAtomicMutationStore`. The request is still checked when it runs: a class
instance with only data fields looks like a plain object to TypeScript, and is refused then.

### Receipt expiry

Every receipt is kept forever by default, so the receipt table only grows. Pass
`receiptRetentionMs` to an atomic store to let receipts expire. Every atomic store takes the same
option and an injectable `now` clock.

- **The boundary.** A receipt is live while its age is at most `receiptRetentionMs`, and expired
  once its age is greater. A replay does not renew a receipt.
- **An expired receipt is absent.** A request whose key matches only an expired receipt is
  evaluated as new: its conditions are checked again, it is applied if they hold, and it gets a
  fresh receipt. A different request under that key is no longer an `idempotency-conflict`. A
  `conflict` never writes a receipt, with or without expiry.
- **Pruning is lazy and bounded.** An atomic write that carries an idempotency key first deletes at
  most `RECEIPT_PRUNE_BATCH` (100) expired receipts in its own transaction. There are no timers, so
  short-lived serverless functions need nothing extra. A host that prefers a schedule calls
  `pruneExpiredReceipts()`, which deletes every expired receipt, one batch per transaction, and
  returns how many it deleted. Pruning never deletes a live receipt. With no window it returns 0.
- **Receipts from an earlier release** carry no creation time. A store with a window stamps them
  with the current time when it first prunes, so they expire one full window later.
- **Whose clock.** Embedded stores use the host's clock. `@mirk/store-postgres` and
  `@mirk/store-libsql` use the database's clock, so hosts with skewed clocks still agree on a
  receipt's age. An injected `now` replaces the clock everywhere for that store; if several hosts
  inject their own clocks, skew between them moves the boundary by the same amount.

**The window must be longer than the longest time a caller may retry or reconcile a request.** A
retry after the window applies the mutation a second time. An app that reconciles old requests
after a job lease expires should leave expiry off or use a window of days, not minutes.

```ts
const store = new InMemoryKv({ receiptRetentionMs: 7 * 24 * 60 * 60 * 1000 });
store.pruneExpiredReceipts(); // 0 until a receipt is older than seven days
```

### Request limits

Request limits guard the wire contract, so the right values depend on how far a request travels.
Every atomic store publishes the limits it enforces as `store.atomicLimits`, and a wrapper
(`namespaceStore`, `toAsync`) reports the limits of the store underneath it.

| Limit             | `DEFAULT_ATOMIC_LIMITS` | `IN_PROCESS_ATOMIC_LIMITS` |
| ----------------- | ----------------------- | -------------------------- |
| `maxOperations`   | 128                     | 4096                       |
| `maxConditions`   | 128                     | 1024                       |
| `maxRequestBytes` | 1 MiB                   | 16 MiB                     |

`InMemoryKv` and the SQLite adapters' `.kv` run in the calling process and use the in-process set:
the request is never serialized onto a network, and the SQLite batch is one local
`BEGIN IMMEDIATE`. A remote or unknown transport should keep `DEFAULT_ATOMIC_LIMITS`.

Override any field when you construct the adapter:

```ts
const adapter = new SqliteAdapter({
  path: "world.sqlite",
  atomicLimits: { maxOperations: 512 },
});
adapter.kv.atomicLimits.maxOperations; // 512
adapter.kv.atomicLimits.maxConditions; // 1024, the in-process default
```

A rejection names the limit and its value, for example
`request has 11 operations; this store's maxOperations is 10`.

**The idempotency outcome cap is not configurable.** An outcome is kept under its key for as long
as its receipt lives, which is forever by default, so
`MAX_ATOMIC_OUTCOME_BYTES` (64 KiB) is a hard cap in every backend, whatever the limits above.

## Async transactions

`AsyncStoreTransactions` is the adapter-level contract for short, database-only transactions over
an async store. `@mirk/store-postgres`, `@mirk/store-libsql`, and the SQLite adapters' awaitable
access implement it.

```ts
interface AsyncStoreTransactions {
  transaction<T>(work: () => T | Promise<T>): Promise<T>;
  afterCommit(notify: () => void): void;
}
```

- Every store call the adapter receives inside `work` joins the transaction. Reads, `getVersioned`,
  and `mutateAtomically` conditions see the transaction's own uncommitted writes.
- A nested `transaction()` joins the outer one as a savepoint. If the nested work throws, only its
  writes roll back, and the outer transaction can still commit. If the outer work throws,
  everything rolls back, nested work included.
- Another adapter instance on the same database is serialized against an open transaction. Its
  compare-and-set waits for the transaction to end and then decides against the committed state,
  so it never succeeds against a version the transaction replaced.
- `afterCommit` callbacks run once each, in registration order, after the outermost commit and
  before `transaction()` resolves. They run outside the transaction, so they can read the store or
  start a new transaction. A rollback discards them, including the callbacks of a nested
  transaction that rolled back. A callback that throws, or returns a rejected promise, does not
  stop the others or fail the commit. Outside a transaction, `afterCommit` runs the callback at
  once.
- **`afterCommit` is best effort.** If the process dies between the commit and the callback, the
  notification is lost. Use it to wake workers early, and keep the durable state that lets them
  find the work without it.

- A version token minted inside work that rolled back is never issued again, so a caller that
  kept it cannot match a later write by accident.
- If a nested transaction's savepoint cannot be rolled back, the nested call still rejects with
  its work's own error, with the rollback failure attached as `rollbackError`. Its writes may still
  be in the transaction, so the outermost transaction rolls back instead of committing and rejects
  with the rollback failure.

Await every store call inside `work`. A call that outlives its transaction throws
`TransactionScopeError` (`transaction-ended`). Calls made from the parent while a nested
transaction runs, and sibling nested transactions, wait for it to finish, so they never land in a
savepoint that may roll back. Do network and object-storage work before or after a transaction,
never inside it: the transaction holds the database's write lock until it ends.

The contract is checked by a shared test suite that every implementing adapter runs, with two
adapter instances on one database. The JSON conformance corpus does not express it: its rules need
interleaved awaits, callbacks, and a second connection. Adapter authors implement it with
`AsyncTransactionCoordinator` from `@mirk/store/transaction`, which owns nesting, scoping across
awaits, and callback delivery over the adapter's begin, commit, rollback, and savepoint statements.

## Transactions across memory stores

`createMemoryTransactions({ kv, log })` from `@mirk/store/transaction` gives an `InMemoryKv` and an
`InMemoryLogStore` one shared transaction, with the same `AsyncStoreTransactions` contract as the
database adapters. Use it in tests and in-memory apps that need rollback across both stores.
Synchronous calls to those stores inside the transaction take part directly:

```ts
import { createMemoryTransactions } from "@mirk/store/transaction";

const transactions = createMemoryTransactions({ kv, log });
await transactions.transaction(() => {
  kv.put("orders", { id: "o17", state: "placed" });
  log.append("order/o17", { type: "placed" });
  transactions.afterCommit(() => notify());
});
```

- **Rollback.** A throw or rejection restores key-values, collections and their order, versions,
  receipts and whole log streams. Nested transactions use savepoints, and a rolled-back nested
  transaction drops its `afterCommit` callbacks. Version tokens are never reused after a rollback.
- **Other callers wait.** While a transaction runs, a direct synchronous call from outside it
  throws, and calls through `toAsync` or `toAsyncLog` wait until it ends. A call through a
  transaction that has ended is refused.
- **One owner.** A store can belong to only one transaction group.
- Keep transactions to short storage work, and make network calls outside them. The plain memory
  imports stay free of native code; this factory uses Node's `async_hooks`.

Memory leases join the same transaction only when you pass their state:

```ts
const state = createMemoryCoordinationState();
const coordinator = createMemoryCoordinator({ state });
const transactions = createMemoryTransactions({ kv, log, coordination: state });
await transactions.transaction(async () => {
  const result = await coordinator.tryAcquire("order/o17");
  if (result.status !== "acquired") throw new Error(result.status);
  kv.put("orders", { id: "o17", state: "claimed" });
  log.append("order/o17", { type: "claimed" });
});
```

Acquiring, renewing and releasing a lease then roll back with the key-values and the log. A
rolled-back acquisition makes its lease handle invalid, and a rolled-back renewal restores the old
expiry. Fencing generations still move forward on rollback, so a generation that a caller saw is
never handed out again. When a release or a failed ownership check inside the transaction loses a
lease, the check throws at once, but the abort reaches the lease's signal only after the commit; a
rollback cancels it and keeps a lease that was valid before. The clock and outside cancellation are not rolled back, and work you
started from a result inside the transaction is not undone.

Inside such a transaction, `tryAcquire` returns `unavailable` at once when another transaction
holds the group, and `runExclusive` keeps its usual retry, cancel and timeout behaviour. Without
`coordination: state`, memory leases commit on their own. A lease state can belong to only one
transaction group.

## Async coordination

A SQLite transaction must finish synchronously, so it cannot cover work that awaits: writing
Markdown files, calling git, or talking to an object store. The coordinator gives
cooperating writers one critical-section primitive for that work:

```ts
import { createSqliteCoordinator } from "@mirk/store/coordination/sqlite";

const coordinator = createSqliteCoordinator({
  path: "var/coordination.sqlite",
  namespace: "specs",
});

await coordinator.runExclusive(
  "specs",
  async (guard) => {
    guard.assertOwned();
    // Read files, write Markdown, update revision state, or run git here.
    guard.assertOwned();
  },
  { waitMs: 5_000, leaseMs: 2_000, renewEveryMs: 500 },
);
```

`@mirk/store/coordination/core` provides the native-free contracts, errors, and production
`systemClock`. The memory entry remains native-free. The historical `@mirk/store/coordination`
entry re-exports the actual `SqliteCoordinator` and factory for compatibility and loads the optional
`better-sqlite3` peer; this import is deprecated in favor of `/coordination/sqlite`.

Each owner receives a unique `ownerToken`, a monotonic `fencingGeneration`, a guard `signal`,
and `assertOwned()`. `runExclusive` renews while its callback runs and releases in `finally`.
Ownership loss aborts the signal. Renewal cannot revive an expired lease, and stale renewal or
release cannot affect a successor. Checking ownership before an unconditional application write
does not fence that write: the application must enforce the generation or record version itself.

For manual ownership, `await coordinator.tryAcquire(key, { leaseMs, signal })` makes one atomic
attempt without queuing, lease contention polling, or sleeping. Explicitly enlisted memory state
returns `unavailable` if its transaction domain cannot admit the attempt immediately. Results are `{ status: "acquired", lease }`,
`{ status: "held", expiresAt }`, or `{ status: "unavailable", retryable: true }`. The SQLite
source uses a non-waiting native lock attempt; a busy database is unavailable, never evidence of
a held lease. Other backend errors propagate. A manual lease adds `expiresAt`,
`renew(leaseMs): Promise<boolean>`, and `release(): Promise<boolean>` to the guard. It never starts
automatic renewal. Release is idempotent and succeeds only for the current unexpired lease.

`createMemoryCoordinator({ state: createMemoryCoordinationState() })` from
`@mirk/store/coordination/memory` implements the same contract. Pass the same state to independent
handles to make them contend. Distinct states are isolated. Generation history survives release
for the lifetime of the shared state. For rollback, explicitly enlist the state as described above.

Both sources accept `clock: { now(), sleep(ms, signal?) }`. The default uses epoch milliseconds
and real timers. An injected clock controls acquisition deadlines, retry sleeps, and renewal.
Its sleep must wake on cancellation and remove pending timers/listeners on completion. Frozen
time leaves waits pending. A wake reevaluates the clock; missed renewal cannot extend an expired
lease retroactively. Contenders on the same handle can take over an expired callback. There is
no local queue hiding expired ownership. All handles sharing a file need comparable epoch clocks.

Defaults are `waitMs` 30 s and `leaseMs` 5 s. Positive waits time out before another attempt at
or after their deadline; `waitMs: 0` makes exactly one immediate attempt. Timeout throws
`CoordinationTimeoutError`; cancelled admission throws `CoordinationAbortedError` without
entering caller work. `busyTimeoutMs` controls constructor schema initialization only, separately
from lease time. Call `close()` on SQLite handles when finished.

The durable coordinator opens its own SQLite connection and commits lease metadata independently
of KV/log transactions, even when both connections use the same file. It does not enlist in those
transactions. Its short lease transactions never remain open while callback work awaits.
Coordination cannot roll back files, object-store writes, or other external effects. A live lease
shows cooperative ownership, not operating-system process liveness.

Renewal and release retry transient native lock contention through the injected clock, stopping
at the current lease expiry. These retries never use a native busy wait. A busy operation does
not by itself establish ownership loss.

## Encrypted records

`@mirk/store/encrypted` seals record bytes for vaults that your product owns, so a storage operator,
sync server, or backup holds only ciphertext. You own account membership, device enrollment, key
creation, recovery, and key rotation. Mirk validates the envelope and binds it to the storage
context you expect.

```ts
import { openEncryptedRecord, sealEncryptedRecord } from "@mirk/store/encrypted";

const context = {
  tenantScope: "tenant:example",
  vaultId: "vault:private-profile",
  recordId: "conversation:welcome",
  revisionId: "rev:0001",
};

const vaultKey = crypto.getRandomValues(new Uint8Array(32));
const envelope = await sealEncryptedRecord(
  context,
  new TextEncoder().encode("private conversation bytes"),
  vaultKey,
  "epoch:alpha",
);

const opened = await openEncryptedRecord(context, envelope, vaultKey);
```

Record V1 uses built-in WebCrypto AES-256-GCM (no dependencies, the same code in browsers and Node)
with a fresh random 96-bit nonce per seal. The additional authenticated data is the canonical JSON
UTF-8 header: version, suite, purpose, tenant scope, vault, record, revision, and key ID. The
JSON-safe envelope is that header plus base64url `nonce` and `ciphertext`. The header has fixed
fields, and unknown fields are rejected. Keys are 32 raw bytes. Context fields are limited to
1 KiB, the key ID to 256 bytes, and plaintext to 64 MiB, checked before allocation and after
decryption.

`openEncryptedRecord` takes the context the caller expects, not the one the envelope claims, so an
envelope moved to another tenant, vault, record, or revision fails. Failures throw
`EncryptedRecordError` with a stable `code`: `authentication-failed` (wrong key, changed bytes, or
substituted context), `invalid-context`, `invalid-envelope`, `invalid-key`, or
`unsupported-format`. It never returns unauthenticated plaintext. Use
`validateEncryptedRecordEnvelope(value)` when a server needs the shared envelope parser without
decrypting.

**What this protects:** the payload's confidentiality and integrity, bound to its context, against
anyone who holds stored envelopes but not the key, such as a storage operator, a sync server, or a
backup. **What it does not:** identifiers, sizes, write timing, and access patterns stay visible;
an endpoint that holds the key sees plaintext; and authentication cannot prove freshness. A server
can withhold records or return an older valid envelope, so detect rollback in your own protocol.

The caller owns:

- creating random vault keys and storing them in a device keystore or an encrypted wrapper;
- choosing the `keyId`, keeping old keys while retained revisions still need them, and
  re-encrypting explicitly when rotating;
- choosing a new `revisionId` for every changed plaintext, and sealing each revision once. Retries
  must resend the exact same envelope, which keeps atomic idempotency digests stable;
- serializing and validating the payload schema, and protecting any decrypted local indexes.

Encrypted artifacts, key distribution, and sync are not provided.

## Sync by design

Embedded backends are **synchronous**. A local SQLite call finishes in microseconds, and an
async-everywhere interface would wrap every local call in a Promise it does not need. A `SyncStore`
lifts to the async interface with `toAsync(store)`, a `SearchStore` with
`toAsyncSearch(search)`, and a `LogStore` with `toAsyncLog(log)`; the reverse is impossible. Use sync for embedded and local stores, and
async only where a remote backend needs it.

## File formats

These sections are for tools that read Mirk files without Mirk. Application code does not need them.

### SQLite file format

The [SQLite format specification](https://github.com/nightwork-dev/mirk/blob/main/docs/format.md)
is the full reference: every historical layout, what an independent reader must do, and fixed
sample files.

The shared SQLite format is **4**, recorded as a decimal string in
`_mirk_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)` under `schema_version`. Package versions
are independent. Both Node drivers and Python use these tables and keys:

| Table | Columns and identity |
| --- | --- |
| `_kv` | `key` primary key, JSON text `value`, `created_at`, `updated_at` |
| `_mirk_tables` | `kind`, logical `name`, unique `table_name`; primary key `(kind,name)` |
| Collection tables | `id` primary key, JSON text `data`, `created_at`, `updated_at`; `rowid` preserves insertion order |
| Declared collection indexes | Ordinary SQLite indexes over JSON expressions, named by the shared index naming function |
| `_mirk_search_schema` | `collection` primary key, `fields_json` array; registry-resolved docs/FTS5 tables and triggers store searchable text and nullable metadata |
| `_mirk_vector_spaces` | `namespace`, `name`, positive integer `dimensions`, `metric='cosine'`, `encoding='float32'`; primary key `(namespace,name)` |
| `_mirk_vector_documents` | `namespace`, `collection`, `id`, nullable JSON text `metadata`; primary key `(namespace,collection,id)` |
| `_mirk_vector_values` | `namespace`, `collection`, `id`, `space`, `vec` BLOB; primary key `(namespace,collection,id,space)`; foreign keys reference the document and space; document deletion cascades |
| `_mirk_log` | `stream`, positive `sequence`, JSON text `record`; primary key `(stream,sequence)` |
| `_mirk_log_generation` | Singleton `id=1`, safe nonnegative `value` allocating generations |
| `_mirk_log_streams` | `stream` primary key, unique positive safe integer `generation` |
| `_mirk_atomic_versions` | `kind`, `collection`, `target_key`, `version`; primary key `(kind,collection,target_key)` |
| `_mirk_atomic_identity` / `_mirk_atomic_sequence` | Singleton `id=1`, `value`; identity prefixes opaque tokens and sequence allocates them |
| `_mirk_atomic_receipts` | `idempotency_key` primary key, `request_digest`, JSON text `result_json`, nullable millisecond `created_at` |

Vector namespaces default to `default`; collections share space declarations only inside that
namespace. Each `vec` is exactly `dimensions * 4` bytes in little-endian IEEE float32 order.
Metadata SQL NULL means absent, distinct from JSON `{}`. JSON uses ordinary UTF-8 JSON text with
object/array order preserved; no language-specific object encoding is stored. Optional coordination
tables `_mirk_coordination_generations`, `_mirk_coordination_leases`, and
`_mirk_coordination_meta` use their separately documented versioned lease format and are preserved.

Open validates version metadata before schema changes. Malformed metadata and unsupported future
versions fail. Recognized pre-registry or version-1/2/3 files migrate atomically under `BEGIN
IMMEDIATE`, with a version recheck after writer admission. Legacy `vectors` and `_vec_meta` move to
the `default` namespace and the selected legacy space (default `default`); raw BLOBs and nullable metadata are copied unchanged.
Invalid dimensions or BLOB lengths abort the migration. An empty legacy file with no dimensions
creates no space. Obsolete vector tables are dropped only after successful copying; the version
is written last. Rollback preserves the old format. Application tables, row order, atomic identity,
versions, receipts and log positions remain intact. Concurrent openers converge on one migration.
A read-only connection requiring migration raises `migration-required` and never migrates.

To copy a database as one file, use the consistent backup operation, or finish a checkpoint
and close writers before copying. Copying the main file alone during active WAL writes omits data.

### Log tables

The log uses three tables, created when a format 4 file is set up. Migration from format 3 gives
existing streams generations in SQLite BINARY name order, without changing any record or sequence.

```sql
CREATE TABLE _mirk_log (
  stream TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  record TEXT NOT NULL,
  PRIMARY KEY (stream, sequence)
) WITHOUT ROWID;
CREATE TABLE _mirk_log_streams (
  stream TEXT PRIMARY KEY,
  generation INTEGER NOT NULL UNIQUE CHECK (generation >= 1 AND generation <= 9007199254740991)
) WITHOUT ROWID;
CREATE TABLE _mirk_log_generation (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  value INTEGER NOT NULL CHECK (value >= 0 AND value <= 9007199254740991)
);
```

The counter has one row with `id = 1`; a fresh file starts at `value = 0`.

### Coordination file format

The source can open a standalone file or coexist with store tables. Its independent format is
version 1: `_mirk_coordination_meta` has exactly one `schema_version INTEGER NOT NULL` row.
Unsupported or malformed versions fail before schema or lease mutations. Recognized unversioned
legacy lease tables are adopted atomically under `BEGIN IMMEDIATE`, preserving leases and generation
history. An unrecognized or incomplete layout is rejected. This version is separate from
`_mirk_meta.schema_version`.

`_mirk_coordination_generations(namespace TEXT NOT NULL, key TEXT NOT NULL,
last_generation INTEGER NOT NULL)` has primary key `(namespace, key)` and retains history after
release. `_mirk_coordination_leases` has the same primary key, followed by `owner_token TEXT NOT NULL`,
`fencing_generation INTEGER NOT NULL`, `acquired_at_ms INTEGER NOT NULL`, `expires_at_ms INTEGER NOT NULL`,
and `updated_at_ms INTEGER NOT NULL`. Timestamps are epoch milliseconds. A lease is expired when
`expires_at_ms <= now`. The default namespace is `default`. TypeScript and Python use these same tables.

## What this package does not do

- Present async behaviour as synchronous, or emulate a capability an adapter cannot honestly
  provide. Unsupported behaviour fails explicitly.
- Run more than one SQLite write transaction at a time, or hide overload behind unbounded retries.
- Provide a writer daemon, job queue, or message bus. The [append-only log](#append-only-log) stores
  records; it does not deliver them.
- Offer synchronous callback transactions as a portable contract, or atomic batches across
  namespaces.
- Manage encryption keys, encrypt artifacts, or sync devices.

## License

Apache-2.0. See [LICENSE](LICENSE).
