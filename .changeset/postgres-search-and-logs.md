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

**Breaking:** every store now refuses a key, collection name, record id or namespace that contains U+0000 or a
lone surrogate, and a lone surrogate in a filter string, before any write (`StoreFilterError` with code
`invalid-identifier` or `invalid-filter-string`; a namespace throws `NamespaceError`, an atomic request is rejected
as `invalid-request`, and the Markdown store throws `invalid-record-id`). The SQLite drivers used to turn a lone
surrogate into U+FFFD, so two identifiers became one row. The in-memory store and the IndexedDB adapter accepted
such identifiers before and now refuse them, and log stream names with U+0000 or a lone surrogate are refused on
every backend. A lone surrogate inside a record's value is not an identifier and is kept as written. A browser
database that already holds such an identifier still lists and exports it, but `get`, `has` and `remove` by that
identifier are refused. The Python port (`mirk-store`, `mirk-store-markdown`) makes the same change.
