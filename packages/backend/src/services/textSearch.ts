import { q } from "../db.js";
import { config } from "../config.js";
import { containsPattern } from "../utils.js";
import { shownMarkdownSql } from "./shownBodySql.js";
import { PDF_TEXT_PLAIN_SQL as PDF_PLAIN, noteWithPdfTextSql, pdfTextValueSql } from "./pdfText.js";

// The one place that knows HOW note text is matched, ranked and highlighted.
// nodeSearch.ts builds the rest of the query (workspace, tags, attributes,
// readableScopeSql, LIMIT) and asks the engine for three SQL pieces:
//
//   const { match, order, keywords } = (await textSearchEngine()).build("n", parsed.text, params);
//   WHERE … AND ${match}          -- title, body or the note's PDF text matches the query text
//   ORDER BY ${order}             -- best first
//   SELECT … ${keywords} AS snippet_terms   -- words to highlight (text[])
//   SELECT … ${pdfText} AS …                -- the note's stored PDF text, for the snippet when the body holds no match
//
// `build` appends its own positional parameters to `params`; the read policy
// stays in the same SQL statement, after them.
//
// Two engines, same result shape:
//   pgroonga — the production server: Groonga's index and relevance score.
//   portable — PGlite (desktop, browser, tests) or any Postgres without pgroonga:
//              ILIKE substring matching (pg_trgm GIN index on the column, so 3+ character
//              terms do not scan), own ranking. Differences are listed in
//              docs/architecture/portable-backend.md.
//
// A note's PDF text (`pdf_text`, services/pdfText.ts) is a third place the whole query may hold in, beside the title and the
// body. It is matched in its plain form (`pdf_text_plain`, migration 245: the page texts, a page per line, not the JSON) through
// its own index on node_attributes, and joins the note by id (`n.id = ANY(ARRAY(…))`): one look-up for the statement, so the
// title/body index scan stays as it was and the planner ORs the two sets of rows (EXPLAIN plans in migration 245). A PDF-only
// hit has no relevance of its own and sorts after the title and body hits (bodyBeforePdfOnly: a tier of its own, not a score).
// Which one runs is decided from the database (the pgroonga extension is
// installed), not from where the code runs; ONDEN_SEARCH_ENGINE=portable|pgroonga forces it.

export type TextSearchSql = {
  /** A boolean SQL expression: the row's title, body or PDF text matches the query text. */
  match: string;
  /** An ORDER BY list, best match first. */
  order: string;
  /** A `text[]` expression: the terms to highlight in the body snippet. */
  keywords: string;
  /** A text expression: the row's stored `pdf_text` (NULL for none), the snippet's source when the body holds none of the terms. */
  pdfText: string;
};

export interface TextSearchEngine {
  readonly name: "pgroonga" | "portable";
  build(alias: string, queryText: string, params: unknown[]): TextSearchSql;
}

/** The title tiers every engine orders by before its own relevance: the title equals the typed
 *  text, then starts with it, then contains it whole, then the rest (a title that merely holds
 *  its words apart, a body match). Typing a note's exact name must put it first, however often
 *  other notes repeat the word; `Note 6` must put `Note 6`, `Note 60` and `My Note 6` before
 *  `Note 166`. The frontend's title pickers keep the same four tiers (lib/noteSearch.ts rankByTitle). */
function titleTiersFirst(alias: string, rawIdx: number): string {
  const title = `lower(${alias}.title)`, typed = `lower($${rawIdx})`;
  return `(${title} = ${typed}) DESC, starts_with(${title}, ${typed}) DESC, (strpos(${title}, ${typed}) > 0) DESC`;
}

/** The tier after the title tiers, the same for both engines and not read from a score: a row the title or the text the note shows matches
 *  comes before a row only its PDF text matches. A PDF-only row is found by a path with no text-index score (0), and a body hit can score 0 too
 *  when the planner does not use the text index, so a score cannot be what puts one before the other. `matchWithoutPdf` is the engine's own
 *  title-or-shown-body test (shownTextMatchSql with the PDF arm left out). */
function bodyBeforePdfOnly(matchWithoutPdf: string): string {
  return `coalesce(${matchWithoutPdf}, false) DESC`;
}
/** The last keys of every ORDER BY: rows that tie on everything above come most recently changed first (the same on every host), then by id, so the order is never the plan's. */
const lastBy = (alias: string): string => `${alias}.updated_at DESC, ${alias}.id`;

/**
 * "The title (or the PDF text) matches, or the text the note SHOWS matches" (services/shownBody.ts: the stored body, or, for a note whose body holds two
 * heads, the merged view in note_shown_bodies), spelled so the stored body's own index still answers it. `title` is the test of what is not the body over
 * `alias` (the title, and the note's PDF text: services/pdfText.ts noteWithPdfTextSql); `bodyHolds(text)` the body's test over a text column.
 *
 *     (title OR bodyHolds(alias.markdown) OR alias.id = ANY(ARRAY(SELECT node_id FROM note_shown_bodies WHERE bodyHolds(markdown))))
 *     AND (alias.id <> ALL(ARRAY(SELECT node_id FROM note_shown_bodies WHERE NOT bodyHolds(markdown))) OR title)
 *
 * A note without a row: the second line holds, the first is the old `title OR markdown`. A note whose view matches: the first line holds by its id, the
 * second because its id is not among the views that do not match. A note whose view does not match: only its title can match.
 * Why the indexes are still used: neither subquery names `alias`, so each is an uncorrelated InitPlan, worked out once per statement over the handful of
 * rows of note_shown_bodies, and its result is a constant array. The first line is then an OR of three tests an index answers on the notes table (the text
 * index on title and on markdown, the primary key on `id = ANY(constant)`): a BitmapOr, the index scans of before plus a key look-up. A correlated EXISTS
 * inside that OR (the first spelling) can be no index arm, so the whole OR fell back to testing every note of the workspace. The second line is a filter
 * on the rows found; `<> ALL` comes first, so a row with no view never runs the title test again. pgroonga_score reads the text index's score of a row
 * found through it; a row found only through its view scores 0 (it still sorts by the title tiers first).
 * Known difference: a view has no text index, so pgroonga tests it row by row, nearer a substring search (stampedMerge/README 「沒做到的」).
 */
function shownTextMatchSql(alias: string, title: string, bodyHolds: (text: string) => string): string {
  return `((${title} OR ${bodyHolds(`${alias}.markdown`)}`
    + ` OR ${alias}.id = ANY(ARRAY(SELECT sb.node_id FROM note_shown_bodies sb WHERE ${bodyHolds("sb.markdown")})))`
    + ` AND (${alias}.id <> ALL(ARRAY(SELECT sb.node_id FROM note_shown_bodies sb WHERE NOT ${bodyHolds("sb.markdown")})) OR ${title}))`;
}

export const pgroongaEngine: TextSearchEngine = {
  name: "pgroonga",
  build(alias, queryText, params) {
    params.push(queryText);
    const i = params.length;
    return {
      match: shownTextMatchSql(alias, `(${alias}.title &@~ $${i} OR ${noteWithPdfTextSql(alias, `${PDF_PLAIN} &@~ $${i}`)})`, (text) => `${text} &@~ $${i}`),
      order: `${titleTiersFirst(alias, i)}, ${bodyBeforePdfOnly(shownTextMatchSql(alias, `${alias}.title &@~ $${i}`, (text) => `${text} &@~ $${i}`))},`
        + ` pgroonga_score(${alias}.tableoid, ${alias}.ctid) DESC, ${lastBy(alias)}`,
      // Phrases whole; OR and -excluded words dropped (D76).
      keywords: `pgroonga_query_extract_keywords($${i})`,
      pdfText: pdfTextValueSql(alias),
    };
  },
};

export type PortableQuery = {
  /** Every group must match; a group matches when any of its terms does (`a OR b`). */
  groups: string[][];
  /** None of these may appear. */
  excluded: string[];
};

/** The query text as the portable engine reads it: words (AND), "phrases", `a OR b`, `-excluded`.
 *  OR binds tighter than the space between words: `a b OR c` is a AND (b OR c). */
export function parsePortableQuery(text: string): PortableQuery {
  const groups: string[][] = [];
  const excluded: string[] = [];
  let joinNext = false;
  for (const token of text.match(/-?"[^"]*"|\S+/g) ?? []) {
    if (token.toUpperCase() === "OR") { joinNext = groups.length > 0; continue; }
    const negated = token.startsWith("-") && token.length > 1;
    const term = (negated ? token.slice(1) : token).replace(/^"|"$/g, "").trim();
    if (!term) continue;
    if (negated) { excluded.push(term); joinNext = false; continue; }
    if (joinNext) groups[groups.length - 1]!.push(term);
    else groups.push([term]);
    joinNext = false;
  }
  return { groups, excluded };
}

export const portableEngine: TextSearchEngine = {
  name: "portable",
  build(alias, queryText, params) {
    const { groups, excluded } = parsePortableQuery(queryText);
    const patternIdx = new Map<string, number>();
    const rawIdx = new Map<string, number>();
    const pattern = (term: string) => {
      if (!patternIdx.has(term)) { params.push(containsPattern(term)); patternIdx.set(term, params.length); }
      return `$${patternIdx.get(term)}`;
    };
    /** The title holds `term` (escaped by containsPattern above): the relevance's title weight. */
    const titleHas = (term: string) => `${alias}.title ILIKE ${pattern(term)}`;
    const raw = (term: string) => {
      if (!rawIdx.has(term)) { params.push(term); rawIdx.set(term, params.length); }
      return `$${rawIdx.get(term)}`;
    };
    // Like the pgroonga engine: the whole query must hold in the title, in the text the note shows, or in the PDF text.
    const holdsIn = (expression: string, nullable = true): string => { // never NULL: bare, as its trigram index (db.ts) is on it
      const col = nullable ? `coalesce(${expression}, '')` : expression;
      const parts = [
        ...groups.map((g) => `(${g.map((t) => `${col} ILIKE ${pattern(t)}`).join(" OR ")})`),
        ...excluded.map((t) => `${col} NOT ILIKE ${pattern(t)}`),
      ];
      return parts.length > 0 && groups.length > 0 ? `(${parts.join(" AND ")})` : "false";
    };
    const body = shownMarkdownSql(alias); // the text the note shows (shownBody.ts), for the score of the rows found
    // no word to look for (only exclusions): this match is false, but such a query does not answer "nothing" today: this engine's query fails on its
    // ORDER BY, and pgroonga's returns every note (issue #2371, a bug main had before merged views)
    const match = groups.length === 0 ? "(false OR false OR false)"
      : shownTextMatchSql(alias, `(${holdsIn(`${alias}.title`)} OR ${noteWithPdfTextSql(alias, holdsIn(PDF_PLAIN, false))})`, holdsIn);
    const terms = groups.flat();
    params.push(queryText);
    const whole = params.length;
    // Relevance: a term in the title weighs 1000, each body occurrence 1 (capped), summed over the terms.
    const score = terms.length === 0 ? "0" : terms.map((t) => {
      const r = raw(t);
      return `(CASE WHEN ${titleHas(t)} THEN 1000 ELSE 0 END`
        + ` + least(999, (length(coalesce(${body}, '')) - length(replace(lower(coalesce(${body}, '')), lower(${r}), ''))) / greatest(length(${r}), 1)))`;
    }).join(" + ");
    return {
      match,
      order: `${titleTiersFirst(alias, whole)}, ${bodyBeforePdfOnly(groups.length === 0 ? "false" : shownTextMatchSql(alias, holdsIn(`${alias}.title`), holdsIn))},`
        + ` (${score}) DESC, ${lastBy(alias)}`,
      keywords: terms.length === 0 ? "ARRAY[]::text[]" : `ARRAY[${terms.map((t) => `${raw(t)}::text`).join(", ")}]`,
      pdfText: pdfTextValueSql(alias),
    };
  },
};

let chosen: Promise<TextSearchEngine> | null = null;

/** The engine for this database: pgroonga when the extension is installed, otherwise portable. */
export function textSearchEngine(): Promise<TextSearchEngine> {
  chosen ??= (async () => {
    const forced = config.str("ONDEN_SEARCH_ENGINE");
    if (forced === "portable") return portableEngine;
    if (forced === "pgroonga") return pgroongaEngine;
    const { rows } = await q(`SELECT 1 FROM pg_extension WHERE extname = 'pgroonga'`);
    return rows.length > 0 ? pgroongaEngine : portableEngine;
  })().catch((error) => { chosen = null; throw error; });
  return chosen;
}

/** For tests that switch the database or the setting between cases. */
export function resetTextSearchEngineChoice(): void {
  chosen = null;
}
