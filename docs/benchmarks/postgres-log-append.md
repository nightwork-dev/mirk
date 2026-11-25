# PostgreSQL log append throughput

Date: 2026-11-25. Machine: Apple M5 Max, Node 24.22.1, PostgreSQL 17.9 on loopback, a fresh
cluster with default settings except `wal_sync_method`. Other work was running on the machine.

`packages/store-postgres/scripts/bench-log.ts` runs each case once against a disposable server and
prints appends per second and the median and 99th percentile of one append's latency. Records are
about 140 bytes. All appends go through one adapter whose pool holds up to 40 connections.

How the log keeps a stream gapless, and why these costs follow, is in the
[adapter README](../../packages/store-postgres/README.md#append-only-log).

## With a real flush on every commit (`wal_sync_method = fsync_writethrough`)

On macOS the default WAL sync does not flush the drive's cache, so the first table below flatters
the disk. This table is the one to read for a server that makes commits durable.

| Case | Appends per second | p50 | p99 |
| --- | --- | --- | --- |
| one stream, 1 writer | 195 | 4.8 ms | 13.8 ms |
| one stream, 8 writers | 220 | 28 ms | 138 ms |
| one stream, 32 writers | 208 | 108 ms | 709 ms |
| 8 streams, 8 writers | 857 | 8.1 ms | 28 ms |
| 32 streams, 32 writers | 3,156 | 8.2 ms | 31 ms |
| 32 streams, 32 writers, each append inside `adapter.transaction` (schema lock) | 207 | 145 ms | 247 ms |
| `kv.set`, 32 writers (schema lock) | 217 | 141 ms | 245 ms |
| 100 appends per transaction, 1 writer | 7,600 | 11.9 ms per 100 | 39 ms per 100 |

One stream is limited by the commit: a stream's row lock lasts until its transaction commits, so
appends to it take turns, and more writers only add queueing. Different streams overlap their
commits. The same 32-stream load inside `adapter.transaction` falls to the one-writer-per-schema
rate, which is why standalone appends take only the stream's row lock.

## Default WAL sync (no drive flush)

| Case | Appends per second | p50 | p99 |
| --- | --- | --- | --- |
| one stream, 1 writer | 10,040 | 0.08 ms | 0.25 ms |
| one stream, 8 writers | 14,605 | 0.42 ms | 2.1 ms |
| one stream, 32 writers | 10,997 | 2.0 ms | 13.7 ms |
| 8 streams, 8 writers | 39,483 | 0.18 ms | 0.52 ms |
| 32 streams, 32 writers | 54,073 | 0.44 ms | 2.0 ms |
| 32 streams, 32 writers, each append inside `adapter.transaction` | 4,472 | 6.3 ms | 19.6 ms |
| `kv.set`, 32 writers | 4,458 | 6.7 ms | 13.2 ms |
| 100 appends per transaction, 1 writer | 11,700 | 8.7 ms per 100 | 10.9 ms per 100 |

## Not measured

A remote server. Over a network each append also pays one round trip, and a stream's lock lasts
that long plus the commit. Run the script against a hosted database to measure it.
