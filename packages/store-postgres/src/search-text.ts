import { tokenize } from "@mirk/store/search";

// ─── Text to tsvector and tsquery text ──────────────────────────────────────
// PostgreSQL's own parser is locale-dependent and would split "v1.2" as a
// version number, so Mirk tokenizes in JavaScript with the shared tokenizer
// and hands PostgreSQL finished lexemes. A token holds only Unicode letters and
// digits, so quoting it can never form tsvector or tsquery syntax.

/** tsvector rejects a lexeme over 2046 bytes; 500 code points is at most 2000. */
const MAX_LEXEME_CODE_POINTS = 500;
/** The query is a list of words: at most this many terms count, and at most
 *  MAX_QUERY_BYTES of term text, so the tsquery stays under PostgreSQL's size
 *  limit (about 1 MB) for any query text. Later terms are ignored. */
export const MAX_QUERY_TERMS = 1024;
export const MAX_QUERY_BYTES = 400_000;

function clampLexeme(token: string): string {
  const points = Array.from(token);
  return points.length <= MAX_LEXEME_CODE_POINTS ? token : points.slice(0, MAX_LEXEME_CODE_POINTS).join("");
}

export function lexemes(text: string): string[] {
  return tokenize(text).map(clampLexeme);
}

/** The query's terms, in order and with repeats: each occurrence scores. */
export function queryTerms(query: string): string[] {
  const terms: string[] = [];
  let bytes = 0;
  for (const token of tokenize(query)) {
    if (terms.length === MAX_QUERY_TERMS) break;
    const term = clampLexeme(token);
    bytes += Buffer.byteLength(term);
    if (bytes > MAX_QUERY_BYTES) break;
    terms.push(term);
  }
  return terms;
}

/** Per-term counts for the ranker: `{"term": [count in field 0, count in field 1, ...]}`. */
export function frequencyJson(tokenLists: ReadonlyArray<readonly string[]>): string {
  const counts = new Map<string, number[]>();
  for (const [field, tokens] of tokenLists.entries()) {
    for (const token of tokens) {
      let row = counts.get(token);
      if (row === undefined) counts.set(token, (row = new Array<number>(tokenLists.length).fill(0)));
      row[field]!++;
    }
  }
  return JSON.stringify(Object.fromEntries(counts));
}

/** tsvector input for matching: one entry per distinct lexeme, no positions. */
export function documentVectorText(tokenLists: ReadonlyArray<readonly string[]>): string {
  const seen = new Set<string>();
  for (const tokens of tokenLists) for (const token of tokens) seen.add(token);
  return [...seen].map((token) => `'${token}'`).join(" ");
}
