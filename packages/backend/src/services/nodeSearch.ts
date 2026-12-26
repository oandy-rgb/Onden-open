import { qUntilAborted } from "../db.js";
import { readableScopeSql } from "./readPolicy.js";
import { notATaskNodeSql } from "./tasksStore.js";
import { TASK_FUNCTION_ID, hasTaskRefSql } from "../spine/taskIdentity.js";
import { memberTagIdsNamed } from "./tagHierarchy.js";
import { NOT_SYSTEM_NODE_SQL } from "../spine/reservedNodes.js";
import type { ActorCtx } from "../types.js";
import { parseSearchQuery, queryTerms, snippetAround, type Snippet } from "@onden/markdown";
import { findPdfLine } from "@onden/markdown/note-pages";
import { textSearchEngine } from "./textSearch.js";
import { SHOWN_MARKDOWN_OF_N } from "./shownBodySql.js";
import { pdfLinesOf, pdfTextPlain } from "./pdfText.js";
import { readableBy, regionQuotesOf } from "./regionQuotes.js";
import { db, numberedSql } from "../dbKysely.js";
import { escapeLike } from "../utils.js";
import { sql as kysql } from "kysely";
import { liveNodeSql } from "../spine/nodeSql.js";
import { PLACE_ATTR, SEARCH_RESULT_LIMIT, parseTextQuery } from "@onden/markdown/contract";
import { sqlLocalDay } from "../localDay.js";
import { LISTED_NODE_SQL } from "../spine/reservedNodes.js";
// Node search extracted from routes/nodes.ts. Parses the query DSL
// (text + #tag + key:value filters), builds a positional-parameter WHERE clause,
// and runs it through the text engine (services/textSearch.ts: pgroonga on the
// server, a portable ILIKE engine where it is not installed). Kept as a service so the route handler is thin
// and the query-building is testable against a real index.
//
// Query syntax: q="kafka #book status:reading"
//   → text "kafka" via pgroonga + node carries #book + attribute status="reading"
// Filters compose with AND. A pure-filter query (e.g. "#book") is valid; text of one
// grapheme or more is valid (textSearch.ts states what each script finds). There is no
// length rule in any caller: this is the one place that decides a query is empty.
//
// `actor` is REQUIRED (read-policy iron law): the caller's COMBINED read scope
// is pushed INTO the WHERE so the LIMIT lands on already-authorized rows. The
// route must not post-filter a materialized result (that under-fills a low-rank
// caller's page). Pass null for the anonymous/public reader.

export type NodeSearchResult = {
  id: string;
  title: string;
  slug: string;
  node_type: string;
  /** Plain text around the first body match plus the ranges to highlight
   *  (@onden/markdown snippet.ts) — never HTML. When the body holds none of the
   *  terms, the same around the first match in the note's PDF text. null when
   *  neither matched (a title-only or pure-filter hit). */
  snippet: Snippet | null;
  /** When the snippet is from the note's PDF text: the page and line it is on (`y`: the line's top in page units, 1000 wide), when the
   *  note keeps where its PDF text is (`pdf_lines`); opening the result goes there. */
  pdf_hit?: { page: string; y: number };
  /** The result is a note whose quoted area of a PDF page holds the words (services/regionQuotes.ts), not its own text. */
  quoted?: true;
  /** A task (hidden #task node), only ever returned when the caller asked for
   *  tasks: the result reads as a task, not a note to open in the editor. */
  is_task: boolean;
};

export type NodeSearchOptions = {
  /** Also return tasks. Off by default: a task is not a note a reader opens
   *  (the agenda lists them); the `[[` picker and the task pages ask for them. */
  tasks?: boolean;
  /** The request went away: stop the statement (db.qUntilAborted). */
  signal?: AbortSignal;
};

export async function searchNodes(workspaceId: string, raw: string, actor: ActorCtx | null, limit = SEARCH_RESULT_LIMIT, options: NodeSearchOptions = {}): Promise<NodeSearchResult[]> {
  const parsed = parseSearchQuery(raw);

  // Reject empty queries: text plus filters must add up to something.
  if (parsed.text.length === 0 && parsed.tags.length === 0 && parsed.attrs.length === 0) {
    return [];
  }

  // Build the WHERE clause piece by piece — sticky on positional parameters
  // so we can route an arbitrary number of tag / attr filters cleanly.
  const params: unknown[] = [workspaceId];
  // Task rows are tasks, not notes a reader opens (the agenda lists them). A
  // note the user hid from the tree stays searchable: hiding tidies the tree,
  // it doesn't make a note unfindable (compositionLaws HIDDEN×CAPABLE).
  // System machinery (the Site Config note, the workspace-config tag) is never
  // a result, as in /api/query and saved views (reservedNodes.NOT_SYSTEM_NODE_SQL):
  // the palette doesn't list it, and the AI's searchNotes tool must not find it.
  const where: string[] = [`n.workspace_id = $1`, liveNodeSql("n"), NOT_SYSTEM_NODE_SQL("n")];
  if (!options.tasks) where.push(notATaskNodeSql("n"));

  // Text predicate, ordering and highlight terms come from the engine; null when the query is filters only.
  const text = parsed.text.length > 0 ? (await textSearchEngine()).build("n", parsed.text, params) : null;
  if (text) where.push(text.match);

  // Tag filters: join via EXISTS so the row is required to be under every
  // tag. "Under" is the one membership rule (tagHierarchy.memberTagIds: the
  // tag, its child tags and the tags extending it), every tag with the name
  // counting, as /api/query `tags` and the tag page count it — `#課程` finds a
  // note tagged only 課程/演算法. An unknown name matches nothing.
  for (const tag of parsed.tags) {
    params.push(await memberTagIdsNamed(workspaceId, [tag]));
    // A task node is under the tasks module's tag without a node_tags row (it references the function), so
    // `#task` with tasks=1 still finds tasks.
    where.push(
      `(EXISTS (
         SELECT 1 FROM node_tags nt
         WHERE nt.node_id = n.id AND nt.tag_id = ANY($${params.length}::uuid[])
       ) OR (${hasTaskRefSql("n")} AND EXISTS (
         SELECT 1 FROM function_refs mr WHERE mr.holder_node_id = ANY($${params.length}::uuid[]) AND mr.function_id = '${TASK_FUNCTION_ID}'
            AND mr.instance = '' AND NOT (mr.config ? 'source_tag_id')
       )))`,
    );
  }

  // Attribute filters: same shape. Case-insensitive value comparison so
  // "status:Done" matches the stored "done"; the key in NFC (the parser's
  // form, D58), so a key stored decomposed before D58 still filters.
  for (const attr of parsed.attrs) {
    params.push(attr.key);
    const keyIdx = params.length;
    params.push(attr.value);
    const valueIdx = params.length;
    where.push(
      `EXISTS (
         SELECT 1 FROM node_attributes na
         WHERE na.node_id = n.id
           AND normalize(na.key, NFC) = $${keyIdx}
           AND lower(na.value) = lower($${valueIdx})
       )`,
    );
  }

  // Read-policy push-down: bound the rows by the caller's COMBINED read set
  // (role/tag-policy visibility ∩ bearer-token tag scope) INSIDE the query, so
  // the LIMIT below applies to already-authorized rows — no post-fetch .filter()
  // that under-fills a low-rank caller's page. Same predicate (and equivalence
  // guard, readableScope.integration.test) as every other list endpoint. Pushed
  // before the LIMIT param so $${params.length} stays the LIMIT placeholder.
  where.push(readableScopeSql(actor, "n", params));

  // Snippet only meaningful when a text query landed; otherwise null so the
  // frontend doesn't render a useless empty snippet.
  //
  // CONTRACT (D76): the snippet is built here with the same snippetAround the
  // app's offline search uses, over the terms the engine matched (phrases
  // whole; OR / -excluded dropped). the extension's HTML snippet function is not used: it
  // returns HTML-escaped fragments (`&amp;`, `&lt;`) that the app showed
  // literally, over raw markdown.
  // The body is the text the note shows (services/shownBody.ts); a task line's box is not part of a snippet's words (snippetPlainText drops it).
  // The PDF text is read only for the rows returned (a sub-select in the SELECT list is evaluated after the LIMIT), and only
  // used when the body has no match.
  const snippetCols = text
    ? `, ${SHOWN_MARKDOWN_OF_N} AS snippet_body, ${text.keywords} AS snippet_terms`
      + `, ${text.pdfText} AS snippet_pdf_text`
    : ``;
  // Pure-filter queries have no relevance, so they order by recency.
  const orderExpr = text ? text.order : `n.updated_at DESC`;

  params.push(limit);
  const sql = `
    SELECT n.id, n.title, n.slug, n.node_type, NOT ${notATaskNodeSql("n")} AS is_task${snippetCols}
    FROM content_nodes n
    WHERE ${where.join(" AND ")}
    ORDER BY ${orderExpr}
    LIMIT $${params.length}
  `;
  type Row = Omit<NodeSearchResult, "snippet"> & { snippet_body?: string | null; snippet_terms?: string[] | null; snippet_pdf_text?: string | null };
  const result = await qUntilAborted<Row>(sql, params, options.signal);
  const rows = result.rows.map(({ snippet_body, snippet_terms, snippet_pdf_text, ...row }) => {
    const inBody = snippet_terms?.length && snippet_body ? snippetAround(snippet_body, snippet_terms) : null;
    const inPdf = !inBody && snippet_terms?.length && snippet_pdf_text ? snippetAround(pdfTextPlain(snippet_pdf_text), snippet_terms) : null;
    return { row: { ...row, snippet: inBody ?? inPdf } as NodeSearchResult, pdfTerms: inPdf ? snippet_terms! : null };
  });
  // A hit in a note's PDF text: the page and line it is on, when the note keeps where its text is (`pdf_lines`).
  const linesOf = await pdfLinesOf(workspaceId, rows.filter((r) => r.pdfTerms).map((r) => r.row.id));
  const found = rows.map(({ row, pdfTerms }) => {
    const pages = pdfTerms ? linesOf.get(row.id) : undefined;
    const line = pages ? findPdfLine(pages, pdfTerms!) : null;
    return line ? { ...row, pdf_hit: { page: line.page, y: Math.round(line.box[1]) } } : row;
  });
  // The words may also be in a quoted area of a PDF page that a note embeds (a picture in its text): those notes come after the text's
  // hits, while the page has room. Only for a plain text query by a reader (not filters, not the public site).
  if (!text || !actor || parsed.tags.length > 0 || parsed.attrs.length > 0 || found.length >= limit) return found;
  const terms = queryTerms(parsed.text);
  const quoting = await notesQuotingTerms(workspaceId, actor, parsed.text, new Set(found.map((r) => r.id)), limit - found.length, !options.tasks);
  return [...found, ...quoting.map(({ quoted, ...row }) => ({ ...row, is_task: false, quoted: true as const, snippet: snippetAround(quoted, terms) }))];
}

/** At most this many notes that quote an area, among those the reader may read, are looked at by one search (the most recently changed first). */
const QUOTING_NOTES_SCANNED = 200;
/** A note's text that quotes an area somewhere (`|ink=`, inkRegion.ts), as a LIKE pattern. */
const QUOTED_AREA_LIKE = `%${escapeLike("|ink=")}%`;

/** The search's other place: the notes `actor` may read whose quoted areas of PDF pages (services/regionQuotes.ts) hold the query
 *  `queryText` — the words are in the picture, not in the note's text. One quoted area must hold the whole query by the rule the text
 *  search reads it with (parseTextQuery: every word or phrase, `a OR b`, no `-excluded` word; case and full-width forms folded),
 *  as the title or the body must. Not those in `exclude` (found already); at most `limit`; tasks left out when `notTasks`. Each with
 *  the quoted text that holds the query. The reader's scope is in the candidates' SQL (readableScopeSql), so notes the reader cannot
 *  read never take the scanned places. */
async function notesQuotingTerms(workspaceId: string, actor: ActorCtx, queryText: string, exclude: ReadonlySet<string>, limit: number, notTasks: boolean): Promise<Array<{ id: string; title: string; slug: string; node_type: string; quoted: string }>> {
  const fold = (value: string) => value.normalize("NFKC").toLowerCase();
  const query = parseTextQuery(queryText);
  const groups = query.groups.map((group) => group.map(fold).filter(Boolean)).filter((group) => group.length > 0);
  const excluded = query.excluded.map(fold).filter(Boolean);
  if (groups.length === 0 || limit <= 0) return [];
  const holdsQuery = (text: string) => {
    const folded = fold(text);
    return groups.every((group) => group.some((term) => folded.includes(term))) && !excluded.some((term) => folded.includes(term));
  };
  // The text a note shows (services/shownBody.ts), as every reader reads it.
  const shown = kysql<string>`${kysql.raw(SHOWN_MARKDOWN_OF_N)}`;
  const scopeParams: unknown[] = [];
  const scope = readableScopeSql(actor, "n", scopeParams);
  const notes = (await db.selectFrom("content_nodes as n").select(["n.id", "n.title", "n.slug", "n.node_type", shown.as("markdown")])
    .where("n.workspace_id", "=", workspaceId).where(kysql<boolean>`${shown} like ${QUOTED_AREA_LIKE}`)
    .where(kysql<boolean>`${kysql.raw([liveNodeSql("n"), NOT_SYSTEM_NODE_SQL("n"), ...(notTasks ? [notATaskNodeSql("n")] : [])].join(" AND "))}`)
    .where(numberedSql<boolean>(scope, scopeParams))
    .orderBy("n.updated_at", "desc").limit(QUOTING_NOTES_SCANNED).execute())
    .filter((c) => !exclude.has(String(c.id)));
  if (notes.length === 0) return [];
  const quotes = await regionQuotesOf(workspaceId, readableBy(workspaceId, actor), notes.map((c) => ({ noteId: String(c.id), markdown: c.markdown ?? "" })));
  return notes.flatMap((c, i) => {
    const hit = quotes[i]!.find((quote) => holdsQuery(quote.text));
    return hit ? [{ id: String(c.id), title: c.title, slug: c.slug ?? "", node_type: c.node_type, quoted: hit.text }] : [];
  }).slice(0, limit);
}


// ── Notes by their place (the map page, modules/map/places.ts) ─────────────
// Here, beside the attribute-filtered search, rather than in a new file: the map reads notes by the `_place`
// attribute under the same pushed-down read scope (nodeStoreOwnership.guard: no new direct reader of these tables).
//
// Which day a note belongs to: a day note's own date (its title or slug, the rule of @onden/markdown dayNote.ts),
// else the day it was made, in the workspace's zone. `noteDaySql` writes that rule in SQL for both reads, so the
// list and the 「還有 N 則沒有地點」 count agree on what 「這個月」 means; mapPlaces.integration.test.ts holds it to
// dayNoteDate.
/** Whether `col` (text) names a real calendar day, YYYY-MM-DD: @onden/markdown isCalendarDay in SQL (a plain cast would
 *  raise on 2026-02-30 instead of saying no, so the month lengths and leap years are written out). */
const calendarDaySql = (col: string) => `(CASE
  WHEN ${col} ~ '^[0-9]{4}-(0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])$' THEN true
  WHEN ${col} ~ '^[0-9]{4}-(0[469]|11)-(0[1-9]|[12][0-9]|30)$' THEN true
  WHEN ${col} ~ '^[0-9]{4}-02-(0[1-9]|1[0-9]|2[0-8])$' THEN true
  WHEN ${col} ~ '^[0-9]{4}-02-29$' THEN (left(${col}, 4)::int % 4 = 0 AND (left(${col}, 4)::int % 100 <> 0 OR left(${col}, 4)::int % 400 = 0))
  ELSE false END)`;
/** The note's day (see above), as YYYY-MM-DD text. */
const noteDaySql = (n: string) => `CASE
  WHEN NOT ${n}.hidden AND ${calendarDaySql(`${n}.title`)} THEN ${n}.title
  WHEN NOT ${n}.hidden AND ${calendarDaySql(`${n}.slug`)} THEN ${n}.slug
  ELSE ${sqlLocalDay(`${n}.created_at`)} END`;
/** The notes a map lists: the reader's live, listed notes (not tags, tasks, or the app's own notes). */
const mapNotesSql = (n: string, actor: ActorCtx, params: unknown[]) =>
  `${n}.node_type = 'content' AND ${n}.hidden = false AND ${LISTED_NODE_SQL(n)} AND ${readableScopeSql(actor, n, params)}`;

/** A pin shows a short summary, so only the start of each body is read (enough to pass a long front matter). */
const MAP_BODY_HEAD = 4000;

/** The reader's notes that carry a place: the stored value as it is, newest day first, at most `limit`. `total` is how
 *  many carry one before the limit (the same on every row), so the caller can say how many were left off. */
export async function notesWithPlace(actor: ActorCtx, workspaceId: string, limit: number) {
  const params: unknown[] = [];
  return (await kysql<{ id: string; title: string; space_id: string | null; day: string; place: string; markdown: string; total: string }>`
    SELECT n.id::text, n.title, n.space_id::text, ${kysql.raw(noteDaySql("n"))} AS day, a.value AS place,
           left(${kysql.raw(SHOWN_MARKDOWN_OF_N)}, ${MAP_BODY_HEAD}) AS markdown, (count(*) OVER ())::text AS total
      FROM content_nodes n
      JOIN node_attributes a ON a.node_id = n.id AND a.key = ${PLACE_ATTR}
     WHERE n.workspace_id = ${workspaceId} AND ${numberedSql(mapNotesSql("n", actor, params), params)}
     ORDER BY day DESC, n.id
     LIMIT ${limit}`.execute(db)).rows;
}

/** How many of the reader's notes have no place, by space and month (YYYY-MM of the note's day). */
export async function notesWithoutPlaceByMonth(actor: ActorCtx, workspaceId: string) {
  const params: unknown[] = [];
  return (await kysql<{ space_id: string | null; month: string; count: string }>`
    SELECT n.space_id::text, left(${kysql.raw(noteDaySql("n"))}, 7) AS month, count(*)::text AS count
      FROM content_nodes n
     WHERE n.workspace_id = ${workspaceId} AND ${numberedSql(mapNotesSql("n", actor, params), params)}
       AND NOT EXISTS (SELECT 1 FROM node_attributes a WHERE a.node_id = n.id AND a.key = ${PLACE_ATTR})
     GROUP BY 1, 2`.execute(db)).rows;
}
