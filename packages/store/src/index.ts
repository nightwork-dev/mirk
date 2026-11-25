// ─── @mirk/store ───────────────────────────────────────────────────────────
// One namespace, code-split subpaths. This root carries ONLY the interface ports
// and their in-memory reference impls — ZERO native deps. Source adapters live in
// subpaths and are NEVER re-exported here, so importing @mirk/store (or /kv, or
// /vector) never drags a native binding (better-sqlite3, …) into a consumer:
//
//   @mirk/store          — interfaces + in-memory refs (this file)
//   @mirk/store/kv       — KvStore port + InMemoryKv
//   @mirk/store/vector   — VectorStore port + InMemoryVectorStore + cosine helpers
//   @mirk/store/sqlite   — SqliteAdapter (KvStore + VectorStore over one connection)
//
// KV is synchronous (SyncStore); AsyncStore is the same surface returning Promises,
// reachable from any sync store via toAsync. The one-way bridge: sync ⊂ async.

// KV port + in-memory reference
export type {
  SyncStore,
  AsyncStore,
  SyncStoreInQuery,
  AsyncStoreInQuery,
  SyncStoreIndexes,
  AsyncStoreIndexes,
  StoreMeta,
  StoreFilter,
} from "./types.js";
export { toAsync } from "./to-async.js";
export { InMemoryStore as InMemoryKv } from "./backends/memory.js";
export type { InMemoryStoreOptions as InMemoryKvOptions } from "./backends/memory.js";
export { namespaceStore, namespaceAsyncStore, NamespaceError } from "./namespace.js";
export type { NamespaceErrorCode, NamespacedStore, NamespacedAsyncStore } from "./namespace.js";
// The adapter-level transaction contract. The coordinator that implements it
// uses node:async_hooks, so it lives at @mirk/store/transaction instead.
export type { AsyncStoreTransactions, AfterCommitNotify } from "./transaction-types.js";
export { StoreFilterError } from "./sql.js";
export type { StoreFilterErrorCode, StoreRange, StoreRangeOperator } from "./sql.js";
// The ordering primitive every port's tie-break is defined in terms of. It was
// only reachable as the deprecated `compareCodePoint` alias on
// `@mirk/store/atomic`; consumers that sort ids alongside the store need it
// under its real name.
export { compareCodePoints } from "./order.js";

// Optional declarative atomic mutation capability. This module is dependency-free
// and remains safe for root/browser imports; native implementations live in
// adapter facets.
export type {
  JsonValue,
  JsonObject,
  StoreTarget,
  StoreVersion,
  VersionedStoreValue,
  SyncVersionedReadStore,
  AsyncVersionedReadStore,
  StoreCondition,
  AtomicStoreOperation,
  AtomicIdempotency,
  AtomicMutationRequest,
  AtomicMutationResult,
  AtomicCompletedMutationResult,
  AtomicMutationRejectionCode,
  SyncAtomicMutationStore,
  AsyncAtomicMutationStore,
  AtomicMutationLimits,
  CanonicalJsonErrorCode,
  JsonCompatible,
  SyncAtomicStore,
  AsyncAtomicStore,
  SyncReceiptPruning,
  AsyncReceiptPruning,
} from "./atomic.js";
export {
  AtomicMutationRejectedError,
  AtomicMutationBackendError,
  AtomicMutationIndeterminateError,
  supportsAtomicMutation,
  supportsAsyncAtomicMutation,
  canonicalDigest,
  canonicalJson,
  CanonicalJsonError,
  DEFAULT_ATOMIC_LIMITS,
  IN_PROCESS_ATOMIC_LIMITS,
  resolveAtomicLimits,
  atomicPut,
  atomicSet,
  jsonValue,
  RECEIPT_PRUNE_BATCH,
} from "./atomic.js";

// Browser and Node WebCrypto sealed record envelopes for app-owned vault keys.
// The API is async by design and is also exposed as @mirk/store/encrypted.
export type {
  EncryptedRecordContext,
  EncryptedRecordEnvelope,
  EncryptedRecordErrorCode,
} from "./encrypted.js";
export {
  ENCRYPTED_RECORD_PURPOSE,
  ENCRYPTED_RECORD_SUITE,
  ENCRYPTED_RECORD_VERSION,
  EncryptedRecordError,
  openEncryptedRecord,
  sealEncryptedRecord,
  validateEncryptedRecordEnvelope,
} from "./encrypted.js";

// Vector port + in-memory reference + shared helpers
export type {
  Vector,
  VectorSpace,
  VectorSpaceOptions,
  VectorQuery,
  VectorStore,
  AsyncVectorStore,
  VectorStoreMeta,
  VectorDocument,
  VectorSearchResult,
  VectorSearchOptions,
} from "./vector/types.js";
export {
  cosineSimilarity,
  vectorToBuffer,
  bufferToVector,
  assertDimensions,
  isUsableVector,
  VectorInputError,
} from "./vector/cosine.js";
export type { VectorInputErrorCode } from "./vector/cosine.js";
export { InMemoryVectorStore } from "./vector/memory.js";
export { toAsyncVector } from "./vector/to-async-vector.js";
export { matchesWhere } from "./vector/filter.js";

// Search port + in-memory reference + shared tokenization helpers
export type {
  SearchStore,
  AsyncSearchStore,
  SearchDocument,
  SearchTextDocument,
  SearchFieldDocument,
  SearchOptions,
  SearchResult,
} from "./search/types.js";
export { InMemorySearchStore } from "./search/memory.js";
export { toAsyncSearch } from "./search/to-async-search.js";
export { tokenize, sanitizeFtsQuery } from "./search/tokenize.js";
export { SearchInputError } from "./search/fields.js";
export type { SearchInputErrorCode } from "./search/fields.js";

// Log port + in-memory reference
export type { LogStore, AsyncLogStore, LogCursor, LogEntry, LogListOptions } from "./log/types.js";
export { InMemoryLogStore } from "./log/memory.js";
export { toAsyncLog } from "./log/to-async-log.js";
export { LogInputError } from "./log/validate.js";
export type { LogInputErrorCode } from "./log/validate.js";

// Graph contract types. The traversal helpers remain available from /graph.
export type {
  Edge,
  Direction,
  GraphTraversalOptions,
  GraphTraversalResult,
  AsyncGraphTraversal,
} from "./graph.js";
