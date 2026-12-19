// The text a note shows, as SQL (services/shownBody.ts says the rule and is the one writer of note_shown_bodies). A leaf: no import, so the low-level readers
// (textSearch.ts, nodeRowProjection.ts) take it without the merge.

/** The text a note shows, as a column expression over `alias` (a content_nodes row): its projection row when there is one, else its stored body. A look-up by
 *  primary key on a table that holds a row only for a note whose body holds two heads. */
export const shownMarkdownSql = (alias: string): string =>
  `COALESCE((SELECT sb.markdown FROM note_shown_bodies sb WHERE sb.node_id = ${alias}.id), ${alias}.markdown)`;
/** The same over the usual aliases, as constants (a SQL text interpolates a constant, never a call: allowlist rule be-sql-interpolation). */
export const SHOWN_MARKDOWN_OF_CONTENT_NODES = shownMarkdownSql("content_nodes");
export const SHOWN_MARKDOWN_OF_CN = shownMarkdownSql("cn");
export const SHOWN_MARKDOWN_OF_N = shownMarkdownSql("n");
export const SHOWN_MARKDOWN_OF_S = shownMarkdownSql("s");
export const SHOWN_MARKDOWN_OF_C = shownMarkdownSql("c");

/** A person's next save over a merged view names this text as its base.
 * Both the orphan sweep and a permanent delete must keep it until then. */
export const SHOWN_BODY_HASHES_SQL = `(SELECT encode(sha256(convert_to(sb.markdown, 'UTF8')), 'hex') AS hash FROM note_shown_bodies sb)`;
