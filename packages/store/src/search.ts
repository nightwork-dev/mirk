// ─── @mirk/store/search ─────────────────────────────────────────────────────
// Full-text search interface (the port) + the in-memory reference impl + the
// shared tokenization helpers. ZERO native deps. Source adapters (e.g.
// @mirk/store/sqlite) implement SearchStore; they are NOT re-exported here.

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
// Document and weight validation, shared with source adapters so every backend
// accepts and rejects the same input.
export {
  DEFAULT_SEARCH_FIELD,
  assertSameSearchFields,
  assertValidFieldWeightValues,
  fieldWeightsFor,
  normalizeSearchDocument,
} from "./search/fields.js";
export type { NormalizedSearchFields } from "./search/fields.js";
// The canonical exact-match meta filter — the same definition /vector exports.
export { matchesWhere } from "./vector/filter.js";
