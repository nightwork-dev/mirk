// Dependency-free checks for the strings a store keeps as identities: keys,
// collection names, record ids and namespaces. A SQL driver turns a lone
// surrogate into U+FFFD, so two identifiers would become one; PostgreSQL text
// holds no U+0000.

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

export function hasLoneSurrogate(text: string): boolean {
  return LONE_SURROGATE.test(text);
}

/** True when `text` holds U+0000 or a lone surrogate. */
export function isUnstorableIdentifier(text: string): boolean {
  return text.includes("\u0000") || LONE_SURROGATE.test(text);
}
