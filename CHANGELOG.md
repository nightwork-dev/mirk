# Changelog

Mirk releases as one version set. Every `@mirk/*` npm package and every `mirk-*` Python
distribution carries the same version and is bumped together, so "mirk 0.12.0" means the same
thing in every package and both languages. Releases up to 2026-09-22 were versioned independently.
This file records each release and repository-wide contract changes.

## 0.17.0 — 2026-12-22

Stored identifiers are checked, and the log and full-text search reach more backends.

### Breaking changes

- **Every store refuses identifiers that cannot be stored.** A key, collection name, record id or
  namespace that contains U+0000 or a lone surrogate is refused before any write, and so is a lone
  surrogate in a filter string (`StoreFilterError` with code `invalid-identifier` or
  `invalid-filter-string`; a namespace throws `NamespaceError`; the Markdown store throws
  `invalid-record-id`). The SQLite drivers used to turn a lone surrogate into U+FFFD, so two
  identifiers became one row. The in-memory store and the IndexedDB adapter accepted such
  identifiers before and now refuse them. A browser database that already holds one still lists
  and exports it, but `get`, `has` and `remove` by that identifier are refused. Log stream names
  with U+0000 or a lone surrogate are refused on every backend. A lone surrogate inside a record's
  value is kept as written. The Python port makes the same change.

  **Check your data before you upgrade.** SQLite files could hold U+0000 in a key, id or collection
  name, for example a key built with `${a}\u0000${b}`. After the upgrade such a record is still
  listed, but it cannot be read by key, replaced or deleted, and a collection with such a name
  cannot be listed. Rewrite those identifiers with 0.16 first. No SQLite format change comes with
  this release.
- **TypeScript only:** `StoreFilterErrorCode` has two new members, `invalid-identifier` and
  `invalid-filter-string`, so an exhaustive `switch` over it needs two more cases.

### New

- **Append-only log on libSQL and PostgreSQL** (`adapter.log`). A PostgreSQL stream has no gaps
  among committed appends, even with many writers on many hosts. PostgreSQL transactions now begin
  at `READ COMMITTED`.
  Opening an existing PostgreSQL schema adds the three log tables and keeps its data.
- **PostgreSQL full-text search** (`@mirk/store-postgres/search`).
- Namespaced stores now offer `listWhereIn`, `ensureIndex` and atomic mutation when the store
  under them does. `@mirk/store/log` exports the argument checks that log adapters share.
  `indexMany` on the in-memory search stores is all or nothing, and the SQLite search facet no
  longer keeps a stale table cache after a failed batch. The Python port gets the same changes.

### Fixed

- **An interrupted upgrade no longer leaves a broken backup.** With `backupPath` (`backup_path` in
  Python), a process killed during the copy left a partial file under the final name. The copy now
  has a temporary name until it is complete. If an upgrade with 0.16 was interrupted, do not trust
  the file at that path: delete it and run the upgrade again.

### Known limit

- **Query statistics do not refresh on a remote libSQL server**, in this release or in 0.16.0. The
  server refuses `ANALYZE`. Results stay correct; some filters over several fields can be slower.
  File databases are not affected.

### Not in this release

`@mirk/better-auth` and unique fields.

## 0.16.0 — 2026-11-19

There is no 0.15.0 release; its changes are part of 0.16.0. Two packages are new:
`@mirk/queue` and `@mirk/sqlite-vec-native`, with the Python distributions `mirk-queue` and
`mirk-sqlite-vec-native`.

### Breaking changes

- **SQLite files move to format 4 when they open.** Both SQLite adapters, the libSQL adapter and
  the Python store upgrade an older file (format 2 or 3) on open by default. The upgrade is one
  way: an older Mirk release cannot open the file afterwards. Pass `migration: "explicit"` to fail
  with `migration-required` and upgrade with `SqliteAdapter.migrate(options)` (or
  `NodeSqliteAdapter.migrate`), or `migration: "refuse"` to never upgrade. `backupPath` writes a
  consistent copy before the upgrade. Stop other clients of the file before it upgrades, and
  reopen them afterwards. `docs/format.md` describes every format.
- **Vectors live in named spaces.** A document holds a `vectors` map, one vector per space, and
  each space has its own dimensions. Declare a space with `ensureSpace(name, { dimensions })` and
  name it when searching: `search(collection, { space, vector }, options)`. Upgrading a file moves
  its old vectors into one space (named `default` unless you choose another). The libSQL, Qdrant
  and Surreal vector adapters take the same shape.
- **Log readers pass a cursor.** `list(stream, { after })` takes a `{ generation, sequence }`
  cursor, not a bare sequence number; `lastCursor(stream)` returns the end of the stream. Deleting
  a stream removes its history, and recreating it starts a new generation, so an old cursor throws
  `stale-cursor`.
- **Coordination import paths.** The native-free contract is `@mirk/store/coordination/core`;
  SQLite coordination is `@mirk/store/coordination/sqlite` and memory coordination
  `@mirk/store/coordination/memory`. `@mirk/store/coordination` still works but is deprecated,
  and it loads the optional SQLite peer.

### New packages

- **`@mirk/queue`** keeps a durable work queue in a Mirk atomic store: enqueue, claims with
  renewable leases that a stale holder cannot use, checkpoints, completion, failure, cancellation,
  recovery of expired claims, and a command key on every change so a retry returns the first
  answer. `start` admits one active item per key. `list` filters by queue, subject, kind and state
  through indexes. It runs no workers and has no retry or scheduling policy.
- **`@mirk/sqlite-vec-native`** is an optional companion for `@mirk/store/sqlite-vec`. It runs
  exact cosine search inside SQLite with sqlite-vec and returns the same results as the built-in
  search. It compiles when installed, never during a query. Without it, search uses the built-in
  engine and reports `accelerated: false`.

### Faster queries

- **The SQLite adapters keep SQLite's query statistics fresh.** Before, they never ran `ANALYZE`,
  so on a filter over two indexed fields SQLite could pick the index that matches most of the
  table. On 300,000 rows a two-field read took 23 ms instead of 0.05 ms. The adapter now runs
  SQLite's own `PRAGMA optimize` when it opens, after `ensureIndex`, after 1,000 changed rows, and
  at close. SQLite analyzes only the tables that need it and limits the work. An automatic refresh
  never waits for another writer; if the lock is held, it is skipped and tried again later.
- `adapter.refreshStatistics()` refreshes on request, and `adapter.lastStatisticsRefresh` reports
  the last refresh: why, which tables, how long, or why it was skipped. The
  `refreshStatisticsAfterChanges` option changes the row count; `0` turns automatic refreshes off.
- **Indexes over several fields.** `ensureIndex(collection, ["a", "b"])` declares one index over
  those fields, in that order. It serves a `where` on the leading fields and, on SQLite and libSQL,
  a range or `sortBy` on the next. On 600,000 rows, a sorted page filtered on three fields took
  85 ms before, 13 ms with fresh statistics, and 0.3 ms with an index over the three fields. An
  empty list throws `StoreFilterError` with code `invalid-index-fields`. A one-field list is the
  same index, under the same name, as the field alone, so indexes declared under 0.14.0 are reused.
- `@mirk/store/sql` exports the shared statistics rule (`statisticsRefresh`) and `indexFields`.
- If you implement `SyncStoreIndexes` or `AsyncStoreIndexes` yourself, `ensureIndex` may now
  receive a list of fields. TypeScript still accepts a `field: string` implementation, so check
  for a list at run time; `indexFields` from `@mirk/store/sql` turns either form into a list.
- **libSQL:** the same statistics refresh, run inside a write transaction the adapter already
  holds. libSQL's engine is SQLite 3.45, so the adapter runs a bounded `ANALYZE` on the tables that
  need it. `refreshStatistics()`, `lastStatisticsRefresh` and `refreshStatisticsAfterChanges` work
  as on SQLite.
- **PostgreSQL:** `ensureIndex` with a list creates one index over `(collection, data -> each
  field)`. A new index is analyzed at once. `refreshStatistics()` runs `ANALYZE` on the schema's
  tables, and `lastStatisticsRefresh` reports it. Autovacuum still refreshes statistics as tables
  grow.
- **Memory, IndexedDB and Surreal:** `ensureIndex` accepts a list and checks it (an empty list
  throws `invalid-index-fields`, which 0.14.0 did not check), then does nothing, as before.

### Other changes

- **Shared transactions in memory.** The in-memory key-values, log and leases you attach can share
  one transaction, with savepoints and rollback. A rolled-back lease cannot be used again.
- **Coordination.** `tryAcquire` makes one immediate attempt. Coordinators take an injected clock
  for waits and expiry.
- **Independent readers.** `docs/format.md` is the reference for the SQLite format. Fixed sample
  files for every format, and readers in Node, Python and Rust that do not use Mirk, check it.
- **Fixtures.** `loadRaw(ref).provenance.fields` names the layer and source field that won each
  resolved field. A Godot addon (`godot/addons/mirk_data`) and the Python `mirk.data` module ship
  the authored-data text edits, diffs and merge policies, with shared test cases.
- The shared conformance corpus has 510 scenarios, replayed by TypeScript and Python.

### Python

The Python distributions move to 0.16.0 with the version set and gain the same behaviour:
statistics refresh and indexes over several fields in `mirk-store` (`refresh_statistics()`,
`last_statistics_refresh`, `refresh_statistics_after_changes`), format 4, named vector spaces, log
cursors, and the new `mirk-queue` and `mirk-sqlite-vec-native`.

## 0.14.0 — 2026-10-23

Indexed collection queries.

### Store

- `listWhereIn` runs as one statement on SQLite, both SQLite adapters, PostgreSQL, and now libSQL,
  which did not implement it before. A call takes at most 10,000 values (`too-many-in-values`).
- `ensureIndex(collection, field)` declares an index on a collection field. It is idempotent, so it
  is safe to call on every start. SQLite, libSQL and the Python SQLite store create the same
  expression index under the same name. PostgreSQL creates two (jsonb, and a `COLLATE "C"` text
  index for code-point string order), using a plain `CREATE INDEX` that blocks writes while it
  builds, so declare indexes at startup. The in-memory, IndexedDB and Surreal stores accept the call
  and do nothing. `where` equality, `listWhereIn`, `sortBy` and range filters use the index.
- Range filters in `where`: `{ seenAt: { gte: since } }`, with `gt`, `gte`, `lt` and `lte`. A number
  bound compares only numbers and a string bound only strings, by Unicode code point. null and
  missing values never match. A bound that is not a finite number or a string throws
  `invalid-range-bound`.
- NaN and infinite numbers in filters throw `non-finite-number` on every backend.
- Field names containing `"`, `\`, control characters or lone surrogates now match on SQLite,
  libSQL and Python, which write path labels the way `JSON.stringify` does.

On 120,000 SQLite records with an index: equality 41 ms to 0.3 ms, a `>= since` range 42 ms to
0.9 ms, a sorted page 118 ms to under 0.1 ms, and `listWhereIn` with 50 values 52 ms to 9 ms.

### Python

`mirk-store` gains `ensureIndex`, range filters and the same validation. All Python distributions
move to 0.14.0 with the version set.

## 0.13.1 — 2026-10-23

### Fixes

- `@mirk/store-libsql` and `@mirk/store-postgres` — `mutateAtomically` now costs a constant number of
  round trips, however many operations a request holds. Before, each operation and each condition
  took its own round trip, and on libSQL each operation also looked up its collection's table
  again, so 100 puts against a remote libSQL database took about 700 round trips. A request now
  takes 3–5 on libSQL and 4–7 on PostgreSQL. With an 80 ms round trip, 100 puts drop from about
  58 s to about 1 s. Conditions are still evaluated under the write lock, receipts still replay,
  and version tokens are still never reused. Older rows without a version token get one on their
  next `getVersioned`, rather than when a condition reads them.

All other packages, and the Python distributions, move to 0.13.1 with the version set and have no
changes.

## 0.13.0 — 2026-10-23

### Breaking changes

- `@mirk/artifact` — `ArtifactMaintenance` audits and repairs only the coordinator's namespace
  (`artifacts` by default). Pass `namespace: null` to repair a whole store; on a shared bucket or
  Blob store that would plan deletions of other applications' files.
- `@mirk/store-postgres` orders keys and sorted strings by Unicode code point on every server, as
  the store contract requires. Databases with a language collation return a different order than
  before.
- `@mirk/artifact-opendal` — `put` failures before the writer closes, including capability
  refusals, arrive as `ObjectWriteRejectedError` with the original error as `cause`.

### Hosted transactions

- `@mirk/store` — the `AsyncStoreTransactions` contract: `transaction(work)` with nested savepoints,
  and `afterCommit(notify)` callbacks that run once, in order, only after the outermost commit.
  Callbacks are best-effort: one lost when a process dies between commit and callback is not
  retried. `@mirk/store/transaction` provides the shared `AsyncTransactionCoordinator`. Both SQLite
  adapters gain `asyncKv`, `asyncTransaction` and `afterCommit`; `namespaceAsyncStore` joins
  `namespaceStore`.
- `@mirk/store-postgres` — versioned reads, atomic mutations with durable idempotency receipts, and
  transactions. Writes to one schema take turns on a transaction-scoped advisory lock, and
  `transactionIdleTimeoutMs` (default 60 s) frees a lock held by a stalled host.
- `@mirk/store-libsql` — the same contract and atomic writes, on local files, `sqld`, and Turso.
  Writers take turns on the database's one write lock. Failures arrive as typed `LibsqlAdapterError`
  codes. New `tablePrefix` and `busyTimeoutMs` options.
- Version tokens are never reissued after a rollback, in any store.

### Artifacts

- `@mirk/artifact-vercel-blob` — first release. Private Vercel Blob object storage with a required
  `root` prefix that it never reads, lists, or deletes outside.
- `ObjectWriteRejectedError` (the write stored nothing, so the coordinator never deletes) and
  `ObjectWriteIndeterminateError` (the outcome is unknown, so the object is kept), raised by the
  memory, file, OpenDAL and Vercel Blob stores.
- A retry adopts identical bytes left at its key; different bytes fail with `object-key-occupied`,
  and maintenance removes such orphans.

### Store

- Optional idempotency-receipt expiry on every atomic store: `receiptRetentionMs`, with lazy bounded
  pruning and `pruneExpiredReceipts()`. Off by default; receipts are kept forever unless a window is
  set. The window must exceed the longest time a caller may retry or reconcile a request.
- `@mirk/store/log` — an append-only log of JSON records per stream, with gap-free sequences
  starting at 1. Implemented by the in-memory store, both SQLite adapters, and Python.
- `SyncAtomicStore`, `AsyncAtomicStore`, `JsonCompatible`, and the `atomicSet`, `atomicPut` and
  `jsonValue` helpers, so callers' own record types fit atomic requests without casts.

### Fixtures and statements

- `@mirk/fixtures` — `validate()` keeps checking a source's other files after one fails to parse;
  positioned parsers add line and column ranges to diagnostics; the CLI help shows the config as
  required for `show` and `explain`.
- `@mirk/statements` — `sourceIds` filters before `limit`; `validAt` matches instant bounds only;
  `db` without `path` takes an explicit coordinator.

### Python

All six distributions move to 0.13.0: the artifact write-ownership behaviour above, the maintenance
namespace default, receipt expiry, and the append-only log, held to the same conformance scenarios
as TypeScript.

### Security

- `zod` is pinned to 4.6.7 for GHSA-mrhx-c7xc-m3w5, which reached the workspace through
  `@vercel/blob`.

## 0.12.0 — 2026-10-23

The first release as one version set: every package moves to 0.12.0.

### Security

Every package now requires a patched Node release: 22.23.4, 24.22.1, or 26.12.1 and later
(CVE-2026-111497). Build and test tooling is updated so `pnpm audit` reports no findings. The
remaining upstream gaps (libSQL's bundled SQLite, and older native TLS libraries in the OpenDAL and
SurrealDB engines) are documented in those packages' READMEs.

### Changes

- `@mirk/store` — `@mirk/store/node-sqlite`, a built-in SQLite adapter on `node:sqlite` with the
  same facets and file format as the better-sqlite3 adapter; better-sqlite3 13 support; a
  transaction whose work returns a promise is rolled back and rejected; the shared
  `sortAndPageStoreItems` helper and code point comparator are exported.
- `@mirk/surreal` — **breaking for older remote servers:** the store now keeps insertion order
  using a SurrealDB sequence, so a remote server must support sequences. Records written by earlier
  versions still load. The store now passes every applicable shared store scenario: empty ids, lone
  surrogates in values, and non-scalar filters now behave as in the other stores. The embedded
  engines are pinned to 3.3.4 and need their separate `node-native` or `wasm-native` peer.
- `@mirk/store-libsql` — `@mirk/store-libsql/remote`, an engine-free remote entry; native vector
  search now runs (the neighbour count was sent as a float and silently fell back to a full scan),
  and native search errors are reported instead of hidden.
- `@mirk/vector-qdrant` — first public release. Async Qdrant vector adapter with exact cosine
  scores, metadata filters, and the storage format shared with the Python adapter.
- `@mirk/artifact` — artifact commits are bound to matching object leases, and direct deletion is
  protected from concurrent writers.
- `@mirk/store-markdown` — empty keys are rejected, index filename collisions and case aliases are
  guarded, and Git commits include only each mutation's own files.
- `@mirk/artifact-opendal` requires OpenDAL Node binding 0.49.13 or later. The other packages
  carry the patched Node baseline and dependency updates.

### Python

- `mirk-artifact`, `mirk-store-markdown`, `mirk-artifact-opendal`, and `mirk-vector-qdrant` are
  new distributions sharing storage formats and conformance scenarios with their TypeScript
  packages. All six Python distributions move to 0.12.0 with the version set.

### Documentation

- Every README is rewritten for first-time readers. Each opens with why you would use the package
  and a runnable example, and keeps its full contract below.
- The Electron compatibility harness is removed; Mirk targets Node runtimes.

## 2026-09-22

### Package train

- `@mirk/store@0.11.0` — encrypted record envelopes (`@mirk/store/encrypted`); per-backend atomic
  mutation limits, overridable at construction; collision-safe physical table naming through a
  `_mirk_tables` registry (existing files are adopted in place); `canonicalDigest`, `sha256Hex`,
  and `sha256HexBytes` exports; the never-executed sqlite-vec path and `forceJsCosine` removed;
  named error classes with stable codes; one busy-retry policy for the SQLite coordinator and
  adapter.
- `@mirk/store-indexeddb@0.2.0` — first public release. Browser adapter for the async store and
  atomic ports, verified against the shared conformance corpus in Chromium. Breaking against the
  earlier private builds: `openIndexedDbAdapter` is the only factory.
- `@mirk/fixtures@0.5.0` — `jsonSchema` type declarations with an injected validator; every source
  orders by code point; duplicate source ids are rejected; `@mirk/fixtures/filesystem` and
  `@mirk/fixtures/package` sources.
- `@mirk/artifact@0.3.0` — deterministic id, clock, and audit-id injection; code point ordering;
  digests reuse `canonicalDigest` (`finalizationDigest` is deprecated); coded errors.
- `@mirk/surreal@0.2.0` — code point `keys()` order; coded errors on every subpath.
  `SurrealObjectStoreGenerationError` now takes a code as its first constructor argument.
- `@mirk/store-libsql@0.2.0` — the table registry; code point vector tie-breaks; coded errors.
- `@mirk/artifact-opendal@0.2.1`, `@mirk/migrate@0.2.1`, `@mirk/statements@0.2.1`,
  `@mirk/store-markdown@0.1.3`, `@mirk/store-postgres@0.1.3` — code point ordering where they sort
  (OpenDAL `list()` also stops returning directory entries; statements fingerprints still accept
  replays written by earlier versions) and coded errors.

Across every package, error messages and base error types are unchanged, and each error class
keeps `name` on its prototype like built-in errors.

### Python

- `mirk-store` and `mirk-fixtures` 0.1.0 — the Python port, held to the same conformance corpus.

### Documentation

- Package READMEs are now the specification for each package; the separate design specs, planning
  notes, and evidence logs were removed from the repository.
- Added `CONTRIBUTING.md` for the development, conformance, and release workflow.
- Added an automated public-documentation integrity and privacy check (`pnpm docs:check`).

## 2026-07-28

### Consolidated public package train

- `@mirk/store@0.8.0` — logical namespaces, bounded SQLite writer waits, transaction modes, graph
  frontier batching, full-text search, and lazy vector dimensions.
- `@mirk/store-libsql@0.1.3` — released against the `@mirk/store@0.8` contract.
- `@mirk/artifact@0.1.1` and `@mirk/artifact-opendal@0.1.1` — durable artifact metadata, integrity,
  lineage, local filesystem bytes, and an OpenDAL object-store binding.
- `@mirk/fixtures@0.1.1` — core, memory, store, reference-graph, materialization, and seeding slices.
- `@mirk/migrate@0.1.1` — checkpointed copy helpers across store, vector, search, graph, and object
  lanes.
- `@mirk/store-markdown@0.1.1` — human-editable Markdown/YAML persistence with derived indexes and
  optional local Git history.
- `@mirk/store-postgres@0.1.1` — async KV and collection storage over one owned or caller-provided
  PostgreSQL pool.
- `@mirk/surreal@0.1.1` — shared-connection store, graph, vector, object-storage, Node, and browser
  WASM-memory adapters.
