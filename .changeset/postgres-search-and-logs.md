---
"@mirk/store": minor
"@mirk/store-postgres": minor
"@mirk/store-libsql": minor
---

Add the append-only log to `@mirk/store-libsql` and `@mirk/store-postgres` (`adapter.log`), and full-text search to
`@mirk/store-postgres` (`@mirk/store-postgres/search`). A Postgres log stream has no gaps among committed appends,
even with many writers on many hosts. Postgres transactions now begin at `READ COMMITTED`.

In `@mirk/store`, a namespaced store now offers `listWhereIn`, `ensureIndex` and atomic mutation when the store
under it does. Every log backend now refuses a stream name with U+0000 or a lone surrogate; the in-memory log
accepted them before. `indexMany` on the in-memory search stores is all or nothing, and the SQLite search facet no
longer keeps a stale table cache after a failed batch. `@mirk/store/log` exports the argument checks that log
adapters share. The Python port (`mirk-store`) gets the same changes: namespace forwarding, stream-name checks and
all-or-nothing `indexMany`.
