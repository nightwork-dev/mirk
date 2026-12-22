# Contributing to mirk

## Develop

Use Node 24.22.1+ or 26.12.1+ for development. CI tests both release lines.
The `.node-version` file selects the patched Node 24 baseline.
The Node 22 compatibility job runs the older adapter suites.
The full conformance matrix and built-in SQLite adapter tests run on Node 24 and 26.
The built-in SQLite adapter requires Node 24 or later.

```bash
pnpm install
pnpm build          # tsup, per package
pnpm test           # vitest — real backends, real persistence, real assertions
pnpm -r typecheck
pnpm docs:check     # public links, package metadata, and workspace READMEs
pnpm audit:dependencies  # public-registry dependency advisories
```

The Python workspace pins managed CPython 3.12.15. Use uv 0.13.5 or later to download this build.

The Python port is a uv workspace at `python/` with members `store`, `fixtures`, `artifact`,
`store-markdown`, `artifact-opendal`, `vector-qdrant`, `queue`, and `sqlite-vec-native`.
Run each member's gates from inside it:

```bash
cd python
export UV_PYTHON_INSTALL_DIR="$PWD/.runtime"
export UV_PYTHON_BIN_DIR="$PWD/.runtime/bin"
uv sync --managed-python --all-packages --locked --group dev --extra vec
cd store             # or another workspace member
uv run pytest -q
uv run pyright
uv run ruff check .
```

The pinned managed build uses OpenSSL 3.5.9 and SQLite 3.53.1.
It includes the WAL-reset fix, but predates the SQLite 3.53.2 FTS5 fixes.
To include those fixes, use a Python build linked against SQLite 3.53.2 or later.

The artifact and Markdown packages run TypeScript exchange tests. These tests rebuild their
TypeScript dependencies. Run package tests sequentially to avoid competing writes to `dist`.

The S3 integration test requires a real service. The supplied harness starts an isolated MinIO
server, creates a temporary bucket, runs the configured tests, and stops the server:

```bash
python3 scripts/run-python-s3-tests.py
```

The harness builds a pinned MinIO source release when `MINIO_BINARY` is unset. This requires Go.
It does not use cloud credentials or a production bucket. The separate S3 CI job runs the same proof.

The direct OpenDAL S3 integration tests use these explicit settings:
`MIRK_OPENDAL_S3_ENDPOINT`, `MIRK_OPENDAL_S3_BUCKET`,
`MIRK_OPENDAL_S3_ACCESS_KEY_ID`, and `MIRK_OPENDAL_S3_SECRET_ACCESS_KEY`.
`MIRK_OPENDAL_S3_REGION` is optional. The tests do not access cloud resources
without these settings.

The Qdrant adapters use a separate real-server harness:

```bash
pnpm build
python3 scripts/run-qdrant-tests.py
```

The harness downloads a pinned Qdrant binary, verifies its checksum, and starts it with temporary
storage on loopback. It runs both languages against that server and rejects skipped or empty suites.
It also writes and reopens records across the two adapters to check their shared storage format.
`QDRANT_BINARY` selects an existing binary of the pinned version. `MIRK_QDRANT_PYTHON` selects an
interpreter with installed wheels; the harness verifies that its imports come from `site-packages`.
For an existing test service, set `MIRK_QDRANT_URL` when running either adapter's tests directly.
Each test creates and removes its own physical collection.

## libSQL server tests

The transaction contract, the store conformance corpus, lease-fencing tests, and failure tests run
against a local file by default. Two settings add real servers:

- `MIRK_LIBSQL_SERVER=/path/to/sqld` starts an isolated loopback `sqld` with temporary data for
  each test file, and stops it afterward. The failure tests kill it mid-transaction.
- `MIRK_LIBSQL_TURSO_URL` and `MIRK_LIBSQL_TURSO_TOKEN` name a disposable hosted database. Every
  table the tests create carries a per-run `tablePrefix`, and the tests drop those tables.

```bash
MIRK_LIBSQL_SERVER=/path/to/sqld pnpm --filter @mirk/store-libsql test
```

To check the packed remote export, build the workspace, then run against a libSQL server
executable:

```bash
MIRK_LIBSQL_SERVER=/path/to/sqld pnpm --filter @mirk/store-libsql test:remote
```

The check starts an isolated loopback server with temporary data and removes it afterward. It
exercises the published remote export over HTTP, WebSocket, and `libsql://` URLs while native
imports are denied. It also checks generated consumer declarations and keeps a negative control for
the native-capable root import.

## SQLite format goldens

Run `pnpm test:format` on Node 24 or 26 to compare the immutable SQLite files with their expected
contents and hashes. Python and Node read the files without opening a Mirk adapter. The Rust probe
pins core format 2, reads a little-endian vector, and refuses newer formats. Install Rust and a
linkable system SQLite library to run that proof. CI checks `rustc` explicitly on both Node lines;
local runs report a skipped Rust proof when the compiler is unavailable.

The files live in `testdata/sqlite-format`, outside the generated conformance corpus. Do not open
historical goldens with an automatically migrating adapter or replace them during normal tests.
The [format specification](docs/format.md) describes their history and provenance. To reproduce
fixtures explicitly, run `python3 scripts/generate-sqlite-format-goldens.py --out <new-empty-dir>`.
The generator refuses an occupied destination. Adding a future format preserves the old binaries
and their hashes; it does not rewrite history to match the current writer.

## The conformance corpus

`conformance/**/*.json` is generated from `packages/store/scripts/scenarios/` and replayed by both
the TypeScript and Python suites. Never hand-edit a scenario file. A change to port behavior lands
with a scenario in the same commit.

```bash
pnpm conformance:gen      # rewrite the shared corpus
pnpm conformance:current  # regenerate into a temporary tree and diff; fails on drift
```

The corpus format and its governance are in [`conformance/README.md`](conformance/README.md).

## Conventions

- **No barrels.** `export *` is forbidden; every entry declares explicit named re-exports.
- **Ports stay native-free.** Never re-export a source adapter from a port subpath, or a bundler
  will pull native code into a client build.
- **Native dependencies are optional peers**, referenced only from the adapter that needs them.
- **Every package has a tsup build.** `publishConfig` rewrites entry points to `dist`; publish with
  `pnpm`, not `npm`.

## Release

Mirk uses Changesets. Do not hand-bump npm package versions.

Mirk releases as one version set. `.changeset/config.json` fixes every `@mirk/*` package to the same
version, so a changeset for any one package bumps them all. The Python distributions in `python/`
carry the same version: after `pnpm version-packages`, set each `python/*/pyproject.toml` `version`
and its `mirk-*` dependency ranges to the new version, then run `uv lock` in `python/`.

```bash
pnpm changeset                  # describe package-impacting changes
pnpm version-packages           # apply versions from pending changesets
pnpm release                    # build, then changeset publish
pnpm release:verify -- --all    # check tarballs, exports, and a clean install per package
pnpm release:receipt -- --all   # the same checks, requiring a clean source tree
```

`release:receipt` writes a receipt that names the source commit and the number of tests each
package executed. `@mirk/store-postgres` needs `MIRK_POSTGRES_TEST_URL` pointing at a live
PostgreSQL; the publication receipt refuses that package unless its integration tests execute.

### Python distributions

`pnpm release` does not publish Python. Build and check the eight distributions after the npm
release, from a clean checkout of the release commit:

```bash
cd python
uv build --all-packages --out-dir ../.mirk-release/python
uvx twine check ../.mirk-release/python/*
```

`mirk-sqlite-vec-native` contains compiled code. `uv build` makes its source distribution and a wheel
for the machine it runs on only. There is no job yet that builds Linux and Windows wheels, and PyPI
refuses a Linux wheel without a `manylinux` or `musllinux` tag. Publishing only its source
distribution works on every platform, but each install then needs a C compiler.

Publish in dependency order, with a PyPI token in `UV_PUBLISH_TOKEN`:

1. `mirk-sqlite-vec-native` (`mirk-store[vec]` pins this exact version)
2. `mirk-store`
3. `mirk-artifact`, `mirk-fixtures`, `mirk-queue`, `mirk-store-markdown`, `mirk-vector-qdrant`
4. `mirk-artifact-opendal`

```bash
uv publish ../.mirk-release/python/mirk_store-*
```
