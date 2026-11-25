# @mirk/store-postgres

> **Mirk's records in PostgreSQL, shared by every process that needs them.** Key-values,
> collections, atomic writes, transactions and an append-only log, with many hosts at once.

## Why

A SQLite file admits one writer at a time. That is fine for one app on one machine. It becomes a
bottleneck when several servers, workers, or processes all write the same data, and a file on one
disk cannot be shared across hosts at all.

PostgreSQL is built for that. Its MVCC lets readers and writers proceed together. This adapter
puts Mirk's key-value and collection interfaces on top of it, so code written against `@mirk/store`
runs unchanged against a shared database.

What you give up compared with the SQLite file in `@mirk/store`:

- **Every call is async.**
- **Key-values, collections and a log.** No vectors, no full-text search, no links.
- **Writes to one schema are serialized.** Every write holds a schema-wide lock until it commits.
- **You run a Postgres server**, and the role needs permission to create the adapter's tables.

## A first look

```ts
import { PostgresAdapter } from "@mirk/store-postgres";

const postgres = await PostgresAdapter.open({
  connectionString: process.env.DATABASE_URL,
});

await postgres.kv.set("settings", { theme: "dark" });
await postgres.kv.put("projects", { id: "mirk", status: "active" });
await postgres.kv.put("projects", { id: "docs", status: "paused" });

const active = await postgres.kv.list("projects", { where: { status: "active" } });
const both = await postgres.kv.listWhereIn("projects", "id", ["mirk", "docs"]);

await postgres.close();
```

Two hosts can claim a job without both winning, and notify only when the claim commits:

```ts
await postgres.transaction(async () => {
  const job = await postgres.kv.getVersioned({ kind: "record", collection: "jobs", id: "job-1" });
  const claimed = await postgres.kv.mutateAtomically({
    conditions: [{ target: { kind: "record", collection: "jobs", id: "job-1" }, expected: "version", version: job!.version }],
    operations: [{ op: "put", collection: "jobs", item: { id: "job-1", holder: "host-a" } }],
  });
  if (claimed.status === "applied") postgres.afterCommit(() => wakeWorker("job-1"));
});
```

## Install

```bash
npm install @mirk/store-postgres
```

`pg` and `@mirk/store` are regular dependencies.

## What it covers

| Capability | Covered | Notes |
| --- | --- | --- |
| Key-values | yes | `postgres.kv` implements `AsyncStore` |
| Collections | yes | same facet, plus the optional `AsyncStoreInQuery` (`listWhereIn`) and `AsyncStoreIndexes` (`ensureIndex`) capabilities |
| Vectors | no | pgvector is not used |
| Full-text search | no | PostgreSQL full-text search is not used |
| Atomic writes | yes | `AsyncAtomicMutationStore`: versioned reads and declarative atomic mutations with idempotent receipts |
| Transactions | yes | the adapter implements `AsyncStoreTransactions`: `transaction()` and `afterCommit()` |
| Append-only log | yes | `postgres.log` implements `AsyncLogStore` (see [Append-only log](#append-only-log)) |

### Where it differs from the reference

The in-memory and SQLite stores are the reference. This adapter follows them for filtering,
ordering, and counting (see [Contract semantics](#contract-semantics)). The differences:

- Calls are async.
- Values and records round-trip through `jsonb`, so they must be JSON-serializable.
- Lone surrogates cannot be stored in `jsonb`.
- The atomic request limits default to the portable remote limits (`DEFAULT_ATOMIC_LIMITS`), not
  the in-process ones. Override them with the `atomicLimits` option.
- No vectors or search.

The adapter replays the shared store conformance corpus, including the atomic scenarios. Its test
suite names each skipped scenario with one of the differences above.

## Connection and ownership

`PostgresAdapter.open()` takes either a `connectionString` (plus optional `poolConfig`), in which
case the adapter owns its `pg.Pool`, or an existing `pool`, which stays caller-owned. The two forms
are mutually exclusive. `close()` is idempotent and ends only an adapter-owned pool; a failed
`open()` follows the same rule.

```ts
import { Pool } from "pg";
import { PostgresAdapter } from "@mirk/store-postgres";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const postgres = await PostgresAdapter.open({ pool, schema: "mirk" });
```

## Reference

### Physical model

The adapter provisions fixed tables in the configured schema (default `mirk`) with
`CREATE ... IF NOT EXISTS`, so the role needs permission to create them unless they already exist:

```sql
mirk.kv(key text primary key, value jsonb not null, updated_at timestamptz not null, version text)
mirk.records(collection text, id text, data jsonb not null,
             ordinal bigint generated always as identity, updated_at timestamptz not null,
             version text, primary key (collection, id))
mirk.atomic_receipts(key text primary key, request_digest text not null, result jsonb not null,
                    created_at bigint)  -- milliseconds since the epoch, indexed
mirk.atomic_state(id integer primary key, identity text not null)
mirk.atomic_versions  -- sequence
mirk.log(stream text, sequence bigint, record text, primary key (stream, sequence))
mirk.log_streams(stream text primary key, generation bigint not null unique,
                 last_sequence bigint not null)
mirk.log_generation(id integer primary key, value bigint not null)
```

Opening an adapter adds the `version` columns to tables created by an earlier release and gives
existing rows a version token. It also adds `atomic_receipts.created_at`; receipts written before
it have no creation time. Upgrade every process that writes to a schema before relying on
atomic writes: an older adapter writes without the lock or a new version.

The schema name is quoted once at construction. Keys, collection names, record IDs, filter fields,
and values are always bound query parameters; they never become SQL identifiers or create tables.
The one exception is `ensureIndex`, whose field name is an escaped string literal inside the index
expression, because an index on a bound parameter cannot exist.

### Contract semantics

`postgres.kv` implements `AsyncStore`, the optional `AsyncStoreInQuery` and `AsyncStoreIndexes`
capabilities, and `AsyncAtomicMutationStore`.

- Values and records must be JSON-serializable and round-trip through `jsonb`; `undefined`,
  functions, symbols, `bigint`, and non-finite numbers throw.
- `get` and `getById` return `null` when absent. `set` and `put` are upserts. `delete` and
  `remove` report whether a row existed.
- `keys(prefix)` matches the prefix literally (`%` and `_` are not wildcards) and returns keys in
  Unicode code point order, whatever the database's collation: ordering uses `COLLATE "C"`, which
  over UTF-8 is byte order and so code point order. Sorted reads order string values the same way.
- `where` is exact top-level JSON equality and distinguishes a missing field from an explicit
  `null`. `listWhereIn` adds exact top-level membership on one field.
- A range `where` value (`{ seenAt: { gte: since } }`) follows the reference: a number bound
  compares `jsonb` numbers, and a string bound compares the text with `COLLATE "C"`, so string
  ranges are in code point order on any server locale. A bound that is not a finite number or a
  string throws `StoreFilterError`.
- `where` and `listWhereIn` values are validated like the reference: an object, array or
  non-finite number throws `StoreFilterError`, and `listWhereIn` takes at most 10,000 values.
- `jsonb` cannot store `\u0000`, so no record has a field whose name holds NUL. Filtering on such a
  field matches nothing, and sorting by it keeps insertion order.
- Unsorted reads return insertion order; updating a record does not move it. Sorted reads put
  missing and `null` values last and break ties by insertion order.
- `count` applies `where` and ignores pagination and sorting. Negative or fractional `limit` and
  `offset` are rejected.

### Declared indexes

`postgres.kv.ensureIndex(collection, field)` creates two expression indexes on the shared
`records` table in one round trip, with `CREATE INDEX IF NOT EXISTS`:

```sql
CREATE INDEX IF NOT EXISTS records_f_<hash> ON "<schema>".records (collection, (data -> 'field'));
CREATE INDEX IF NOT EXISTS records_s_<hash> ON "<schema>".records (collection, ((data ->> 'field') COLLATE "C"));
```

A list of fields declares one index over them, in that order, which serves equality on its leading
fields and a number range on the next one:

```sql
CREATE INDEX IF NOT EXISTS records_c_<hash> ON "<schema>".records (collection, (data -> 'a'), (data -> 'b'));
```

`<hash>` is the first 32 hex digits of the SHA-256 of the collection name and each field, joined by
NULs. A one-field list is the same as the field alone.
The first index serves equality, `listWhereIn` and number ranges; the second serves string ranges.
`sortBy` orders by type, then by value, and no index serves that order. The indexes are built with
a plain `CREATE INDEX`, which blocks writes to `records` while it runs: declare them at startup,
before the table is large, or create them yourself with `CREATE INDEX CONCURRENTLY` under the same
names.

### Query statistics

PostgreSQL's autovacuum refreshes planner statistics by itself as a table changes. A new expression
index has none until `ANALYZE` reads its expression, and autovacuum only analyzes after rows
change, so `ensureIndex` runs `ANALYZE` on the schema's tables when it creates an index.
`await postgres.refreshStatistics()` runs the same `ANALYZE` on request, for example straight after
a bulk import, and `postgres.lastStatisticsRefresh` reports the last one the adapter ran.

### Atomic writes and versions

`postgres.kv` implements `AsyncAtomicMutationStore`. Version tokens read `<identity>-v<n>`, where
`identity` is a random UUID recorded when the schema is first provisioned and `n` comes from a
per-schema PostgreSQL sequence. Every `set` and `put`, plain
or atomic, takes the next number; `delete`, `remove`, and a conflict take none. A rolled-back
write keeps its number, so no later write can reissue a token a caller already saw. Treat tokens
as opaque.

A `mutateAtomically` call sends the same number of queries whatever its size: one reads every
condition target, one statement applies every operation and issues its tokens, and a keyed
request adds its receipt reads and writes.

Idempotency receipts are durable rows. They survive other writes to the same target and adapter
restarts, so a retried request with the same key replays the first result. A connection failure
while a standalone `mutateAtomically` commits leaves the outcome unknown; the call throws
`AtomicMutationIndeterminateError`, and retrying with the same idempotency key is safe. A failure
before COMMIT was sent, such as a connection that could not be opened, is reported as the
underlying error: nothing was applied.

#### Receipt expiry

Receipts are kept forever by default. `receiptRetentionMs` lets them expire, with the rules in the
`@mirk/store` README's "Receipt expiry" section: a receipt is live while its age is at most the
window, a request whose key matches only an expired receipt is applied as new, and a keyed write
prunes at most 100 expired receipts under the schema lock. `postgres.kv.pruneExpiredReceipts()`
deletes the rest, one short transaction per batch, and returns how many it deleted.

```ts
const postgres = await PostgresAdapter.open({ pool, receiptRetentionMs: 3 * 24 * 60 * 60 * 1000 });
await postgres.kv.pruneExpiredReceipts();
```

The database's clock stamps and judges every receipt, so hosts with skewed clocks agree on a
receipt's age. The `now` option replaces it with a host clock, mainly for tests. A store with a
window stamps a receipt from an earlier release with the current time when it first prunes, so it
expires one full window later. **The window must be longer than the longest time a caller may
retry or reconcile a request**: a retry after it applies the mutation again. A host that
reconciles old receipts after an expired job lease should leave expiry off or use a window of
days.

### Transactions

`postgres.transaction(work)` runs `work` in one transaction on one pooled client. It implements the
[`AsyncStoreTransactions`](../store/README.md#async-transactions) contract: `kv` calls inside
`work` join it, a nested call is a savepoint, and `afterCommit` callbacks run once, in order, after
the outermost commit. **`afterCommit` is best effort:** if the process dies between the commit
and the callback, the notification is lost.

Serialization is per schema. Every transaction, and every write outside one, takes a
transaction-scoped advisory lock on the schema name (`pg_advisory_xact_lock`), so writers on any
connection or host take turns. This includes conditions on targets that do not exist yet, which
row locks cannot cover. Reads do not take the lock and see committed data. The cost is write
throughput: one writer per schema at a time. Use separate schemas for independent data.

Keep transactions short and database-only. A transaction holds a pooled client and the schema lock
until it ends. A host that freezes or dies mid-transaction cannot hold the lock for long: each
transaction sets `idle_in_transaction_session_timeout` (option `transactionIdleTimeoutMs`, default
60000 ms, `0` disables), so PostgreSQL ends a session that sits idle that long and releases its
locks; that transaction then fails. Waiting for the lock behind a holder that is still working has
no limit of its own; set `lock_timeout` in `poolConfig` if you need one. Do not await another
adapter's writes to the same schema inside a transaction; they wait for the lock this transaction
holds.

An adapter that owns its pool listens for connection errors, so a session the server ends cannot
crash the process. If you pass your own `pool`, attach a `pool.on("error", …)` listener as
node-postgres recommends.

### Append-only log

`postgres.log` is the [`AsyncLogStore`](../store/README.md#append-only-log) of `@mirk/store/log`:
per-stream sequences that start at 1 and have no gaps among committed appends, generation and
sequence cursors, and whole-stream deletion. It passes the same shared scenarios as the in-memory
and SQLite logs, and a suite that appends from several connections at once.

```ts
const seq = await postgres.log.append("jobs/42", { event: "queued" }); // 1
const { generation } = (await postgres.log.lastCursor("jobs/42"))!;
await postgres.log.list("jobs/42", { after: { generation, sequence: seq }, limit: 100 });

// A record and its history commit together or not at all.
await postgres.transaction(async () => {
  await postgres.kv.put("jobs", { id: "42", state: "running" });
  await postgres.log.append("jobs/42", { event: "started" });
});
```

**How a stream has no gaps, with many writers on many hosts.** Each stream has one row in
`log_streams` that holds its generation and its highest sequence. An append is one statement: it
adds one to that counter and inserts the record under the number it returns. The `UPDATE` takes the
row's lock, and the lock lasts until the transaction ends. A second append to the same stream waits
for it, then reads the counter the first one committed (under `READ COMMITTED`, PostgreSQL re-reads
a row it waited for). An append that rolls back undoes the counter and the record together, so its
number goes to the next append. A PostgreSQL sequence would not do this: `nextval` is not
transactional, so a rolled-back append would leave a hole.

**Isolation level.** The wait needs `READ COMMITTED`. Every transaction the adapter opens (its own
`transaction()`, each write, creating or deleting a stream, and opening a schema) begins with
`BEGIN ISOLATION LEVEL READ COMMITTED`, whatever the server, database or pool defaults to. An append
to a stream that exists is a single statement outside any adapter transaction, so it runs at the
session's default, which the adapter cannot set for it. If that default is `REPEATABLE READ` or
`SERIALIZABLE`, PostgreSQL ends the statement with `40001` instead of letting it wait. The statement
wrote nothing, so the adapter tries it again up to 10 times on a new snapshot. If every try loses, or
a deadlock (`40P01`) ends a log write, the call rejects with `AtomicMutationBackendError`
(`serialization-failure`, `retryable: true`), the error `mutateAtomically` uses. Nothing was written;
retry the call. Keep the default at `READ COMMITTED` and this never shows. Inside
`postgres.transaction(work)` the transaction is already at `READ COMMITTED`.

Creating a stream and deleting one first take the schema's advisory lock, the same lock every
`kv` write and transaction takes. Every operation that holds more than one lock takes the schema
lock first. An append to a stream that exists takes only that stream's row lock. No two operations
can wait on each other in a cycle, so there is no deadlock, and the test suite mixes transactions,
new streams, deletions and appends from four connections to check it. `deleteStream` removes the
stream row first and the records in a second statement, so it also removes what an append that was
waiting for the row committed before it.

Inside `postgres.transaction(work)` an append joins the caller's transaction, and keeps its stream's
row lock until the transaction ends. Reads (`get`, `list`, `lastCursor`, `lastSequence`) take no
lock; each is one statement, so a `list` never mixes two incarnations of a stream.

**What it costs.** One round trip per append to a stream that exists. The first append to a new
stream takes about nine (counted from the code): the update that finds no stream, then a transaction
that takes the schema lock, creates the stream and inserts the record. Appends to one stream run one at a time, each for as long as its commit
takes. Appends to different streams run in parallel. Measured on a laptop with PostgreSQL 17 over
loopback, with each commit flushed to disk and 140-byte records
([benchmark](../../docs/benchmarks/postgres-log-append.md)):

| Case | Appends per second |
| --- | --- |
| one stream, one writer | 195 |
| one stream, 32 writers | 208 |
| 32 streams, 32 writers | 3,156 |
| 32 streams, each append in `postgres.transaction` (schema lock) | 207 |
| 100 appends in one transaction | 7,600 |

A stream's rate is about one over the commit time, so batch appends to one hot stream in a
transaction, or spread load over streams. Do not wrap standalone appends in `postgres.transaction`;
that takes the schema lock and serializes every stream.

**Stream names.** PostgreSQL text holds no U+0000, and the driver turns a lone surrogate into
U+FFFD, which would make two names one. Every log operation refuses such a name with
`LogInputError` (`invalid-stream`). So do the other backends, in both languages.

**Records are stored as text, not `jsonb`.** A record comes back as it was appended: key order,
number spelling, `\u0000` and a lone surrogate inside a string are kept, as in SQLite.

**An append that fails because the connection broke may or may not have been applied.** Read the
stream's last cursor before you append again.

### Not supported

- `LISTEN`/`NOTIFY` change streams.
- PostgreSQL full-text search or pgvector facets.
- Schema migrations beyond the idempotent provisioning above.

## License

Apache-2.0
