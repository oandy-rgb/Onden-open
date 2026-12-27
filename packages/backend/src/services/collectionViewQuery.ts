// The workspace query executor (runWorkspaceQuery) and saved views on it
// (executeView). docs/architecture/workspace-query.md is the contract.
//
// runWorkspaceQuery runs one @onden/markdown WorkspaceQuery — a source (a tag's
// members, a note's subtree, the whole workspace), AND-ed filters, sorts and an
// offset page — as one SQL statement, bounded by what the actor may read
// (readPolicy.readableScopeSql, pushed into the statement: LIMIT/OFFSET and
// `total` count only rows the actor reads). Filters are the shared compiler's
// (services/filter/sqlClauses.ts): eq ne contains empty nempty gt gte lt lte;
// a bare date against a date is a workspace day (localDay.ts). Each row carries
// its identity and the `columns` asked for, filled in one query (no N+1).
//
// It is the one entrance for saved views, onden-query blocks (services/nodeQuery.ts: block nodes in the same list)
// and onden-base blocks (services/baseBlockQuery.ts: the filter tree, filter/matchSql.ts), and for what a publish
// freezes of either. The read rule, the day rule, the page limits and what never lists are all in here.
//
// Built-in fields (BUILT_IN_FIELDS): title, slug, updated_at, created_at,
// sort_order; any other field is a node_attributes row (missing renders null;
// range ops and sorts read the row's value_type, regex-guarded so a stray
// value is excluded or sorts last instead of failing the query).

import { q } from "../db.js";
import { sqlIdentifier } from "../sqlText.js";
import { MANUAL_KEY_N_ASC, MANUAL_KEY_N_DESC, MANUAL_TIE_N_ASC, MANUAL_TIE_N_DESC, SIBLING_ORDER_N, UNSORTED_ORDER_N } from "./orderKeys.js";
import { memberTagIds, memberTagIdsNamed } from "./tagHierarchy.js";

import { appendFilterClauses, CHANGED_AT_SQL, PUBLISHED_CHANGED_AT_SQL, resolveMatch, type FilterClause } from "./filter/index.js";
import { blockQuerySql } from "./blockNodes.js";
import { SHOWN_MARKDOWN_OF_N } from "./shownBodySql.js";
import { notATaskNodeSql } from "./tasksStore.js";
import { numericValueSql } from "./attributeNumber.js";
import { LISTED_NODE_SQL } from "../spine/reservedNodes.js";
import { MAX_OFFSET, pageOf, pageSql, type PageInput } from "./paging.js";
import type { ExecRow, Page } from "@onden/contract";
import { BUILT_IN_FIELDS } from "@onden/markdown";
import { WIKILINK_SQL_PATTERN } from "@onden/markdown/base-query";
import { PLACE_ATTR, QUERY_PAGE_MAX, queryFromView, type QuerySort, type QuerySource, type WorkspaceQuery } from "@onden/markdown/contract";
import { liveNodeSql, liveTagNodeSql } from "../spine/nodeSql.js";
import { readableScopeSql } from "./readPolicy.js";
import type { ActorCtx } from "../types.js";
export type { FilterClause };

export interface SortClause {
  field: string;
  dir: "asc" | "desc";
}

/** Where a view's rows come from (docs/architecture/views-as-modules.md
 *  「檢視的來源」): a tag's members, or a note's children. */
export type ExecSource = { tagId: string; parentId?: never } | { parentId: string; tagId?: never };

export type ExecOptions = ExecSource & {
  /** Who reads: every row is one this actor may read (readableScopeSql). */
  actor: ActorCtx | null;
  workspaceId: string;
  filters: FilterClause[];
  sorts: SortClause[];
  visibleFields: string[];
  /** Fields the layout places rows by (placementFields): their values are
   *  filled in `attributes` whether or not the view shows them as columns. */
  placementFields?: readonly string[];
  limit?: number;
  /** Page offset (0-based). */
  offset?: number;
  /** Only these notes may be rows (the publish freeze lists published notes only), within what `actor` reads. */
  within: readonly string[] | null;
};

/** The fields a saved view's layout places its rows by: the grouping field
 *  (board columns, table groups) and `layout_config`'s calendar date / gallery
 *  cover field. The frontend's placementChanges (LayoutChooser) adds the same
 *  fields to visible_fields; this is the server's half, so a view that does
 *  not list its grouping field still gets its values. */
export function placementFields(view: { group_by?: string | null; layout_config?: Record<string, unknown> | null }): string[] {
  const fields = [view.group_by, view.layout_config?.date_field, view.layout_config?.cover_field];
  return fields.filter((f): f is string => typeof f === "string" && f !== "");
}

/** A saved view's page size: 200 rows by default, at most 500. */
export const VIEW_PAGE = { default: 200, max: QUERY_PAGE_MAX };

// Every built-in field is a column a view can sort by (the one list: @onden/markdown sharedContract).
const SORT_WHITELIST = new Set<string>(BUILT_IN_FIELDS);

/** A page of rows: `total` counts every match across pages, `next` is the next page's offset or null. */
export type QueryResult = Page<WorkspaceRow> & { total: number; count: number };

/** Run a saved view (its filters and sorts over its source) for `actor`: runWorkspaceQuery on the view's spec. */
export async function executeView(opts: ExecOptions): Promise<QueryResult> {
  const source = opts.parentId !== undefined ? { parentId: opts.parentId } : { tagId: opts.tagId };
  const query = queryFromView(source, opts, { limit: opts.limit ?? VIEW_PAGE.default, offset: opts.offset ?? 0 });
  return runWorkspaceQuery(opts.actor, opts.workspaceId, query, {
    columns: [...opts.visibleFields, ...opts.placementFields ?? []],
    within: opts.within,
    published: false,
  });
}

/** The source as a predicate on `n` (appends its params). `memberTags` receives the tags a tag source names: block
 *  nodes are listed by them. */
async function sourceSql(workspaceId: string, source: QuerySource, params: unknown[], memberTags: string[]): Promise<string> {
  const tagged = (tagIds: string[]) => {
    memberTags.push(...tagIds);
    params.push(tagIds);
    return `EXISTS (SELECT 1 FROM node_tags nt WHERE nt.node_id = n.id AND nt.tag_id = ANY($${params.length}::uuid[]))`;
  };
  switch (source.kind) {
    case "workspace": return "TRUE";
    // A tag's members: the tag, its child tags and the tags that extend it (tagHierarchy.memberTagIds, the one membership rule).
    case "tag": return tagged(await memberTagIds(workspaceId, source.tagId));
    // Every tag with one of these names, case-insensitive (the onden-query block's rule; memberTagIdsNamed). An unknown name matches nothing.
    case "tagNamed": return tagged(await memberTagIdsNamed(workspaceId, source.names));
    case "subtree":
      params.push(source.rootId);
      return source.depth === "children"
        ? `n.parent_id = $${params.length}::uuid`
        : `n.id IN (WITH RECURSIVE below(id) AS (
             SELECT c.id FROM content_nodes c WHERE c.workspace_id = $1 AND c.parent_id = $${params.length}::uuid
             UNION SELECT c.id FROM content_nodes c JOIN below b ON c.parent_id = b.id)
           SELECT id FROM below)`;
  }
}

type QueryOptions = {
  /** Fields whose values each row carries in `attributes`. */
  columns?: readonly string[];
  /** Only these notes may be rows (narrows, never widens: the read rule still applies); null: every note the actor reads. */
  within: readonly string[] | null;
  /** List the block nodes carrying the source's tags in the same rows, each right after its note (§9 of
   *  docs/architecture/block-nodes.md). Not for a query that filters: a block has no fields. */
  blocks?: boolean;
  /** An onden-base block's reading: content notes only (no canvases), hidden ones too but no tasks, `columns` are
   *  properties even when a built-in column shares the name, and at most `cap` rows in all (its view's `limit`). Ties keep the manual order. */
  base?: { cap?: number };
  /** The published site's reading (filter/matchSql.ts MatchContext.published); ties by when a note was made. */
  published: boolean;
};

export type QueryBlockRef = { id: string; ref: string; label: string };
/** A row of runWorkspaceQuery: a note's, or (with `blocks`) a block's — its note's fields and the block. */
type WorkspaceRow = ExecRow & { block?: QueryBlockRef };

/**
 * One page of the rows `query` selects that `actor` may read. Read-only;
 * every value is a bound parameter.
 */
export async function runWorkspaceQuery(
  actor: ActorCtx | null, workspaceId: string, query: WorkspaceQuery,
  { columns = [], within, blocks = false, base, published }: QueryOptions,
): Promise<QueryResult> {
  const params: unknown[] = [workspaceId];
  const memberTags: string[] = [];
  const source = await sourceSql(workspaceId, query.source, params, memberTags);
  const where: string[] = [
    `n.workspace_id = $1`,
    liveNodeSql("n"),
    // A note hidden from the tree is still in a base, as in the app's list of notes; a task (hidden #task) is not.
    base && !published ? notATaskNodeSql("n") : `n.hidden = false`,
    // Tag definitions and system machinery never list (the same rule as
    // /api/query; Bases drops system rows).
    LISTED_NODE_SQL("n"),
    source,
    // The read rule inside the statement (audit 2026-06-12 #1: saved views leaked
    // read-restricted nodes' titles/slugs/attributes to low-role callers).
    readableScopeSql(actor, "n", params),
  ];
  if (base) where.push(`n.node_type = 'content'`);
  if (within) {
    params.push(within);
    where.push(`n.id = ANY($${params.length}::uuid[])`);
  }

  // Filters and the filter tree — the shared SQL clause compiler (services/filter/sqlClauses.ts).
  appendFilterClauses(query.filters, where, params, "n");
  if (query.match) {
    const rows = { where: where.join(" AND "), params: [...params] };
    appendFilterClauses([await resolveMatch(query.match, { actor, workspaceId, rows, published })], where, params, "n");
  }

  // Sorts — built-in columns by name (whitelist); any other field by its typed
  // attribute value (attributeSortSql: number, then date, then text; missing last).
  const orderParts: string[] = [];
  const ties: string[] = []; // after every sort the view sets (orderKeys.ts, the manual order's two parts)
  for (const s of query.sorts) {
    const dir = s.dir === "desc" ? "DESC" : "ASC";
    if (s.of) {
      orderParts.push(...ownedSortSql(s, dir, params, published));
    } else if (s.field === "sort_order") {
      orderParts.push(dir === "DESC" ? MANUAL_KEY_N_DESC : MANUAL_KEY_N_ASC);
      ties.push(dir === "DESC" ? MANUAL_TIE_N_DESC : MANUAL_TIE_N_ASC);
    } else if (SORT_WHITELIST.has(s.field)) {
      orderParts.push(`n.${sqlIdentifier(s.field)} ${dir} NULLS LAST`);
    } else {
      orderParts.push(...attributeSortSql(s.field, dir, params, "n"));
    }
  }
  // Equal sort values would leave the order of their rows to the planner, and
  // each page is its own query: "load more" could repeat or skip them. The id
  // is the unique last key.
  if (base || published) orderParts.push(published ? `n.created_at ASC, n.id ASC` : SIBLING_ORDER_N);
  // No sort set: by title, then id (a table whose rows share one manual number always listed that way); the manual order is not the default.
  else if (orderParts.length === 0) orderParts.push(UNSORTED_ORDER_N);
  else orderParts.push(...ties, `n.id ASC`);

  // Route callers parse ?limit/&offset with services/paging.parsePage; this
  // clamp keeps internal callers (agent tools) in range too.
  const page: PageInput = {
    limit: Math.min(Math.max(Math.floor(query.page.limit), 1), QUERY_PAGE_MAX),
    offset: Math.min(Math.max(Math.floor(query.page.offset), 0), MAX_OFFSET),
  };

  // One extra (probe) row says "there's more" (M1); `count(*) OVER ()` is the
  // whole match, so the table can say 200 of 350 (D66). LIMIT/OFFSET are
  // bound parameters (services/paging.pageSql).
  const whereSql = where.join(" AND ");
  // With `blocks`, the rows are a union of the notes and the block nodes, joined back to their note to sort and show.
  const unioned = blocks && (query.source.kind === "tag" || query.source.kind === "tagNamed") && query.filters.length === 0 && !query.match;
  const hits = unioned
    ? `WITH hits AS (
         SELECT n.id AS note_id, NULL::uuid AS block_id, NULL::text AS block_ref, NULL::text AS label, NULL::timestamptz AS block_at
           FROM content_nodes n WHERE ${whereSql}
         UNION ALL ${blockQuerySql(params, { tagIds: memberTags, actor, within: within ?? null })})`
    : "";
  const from = unioned ? "FROM hits h JOIN content_nodes n ON n.id = h.note_id" : `FROM content_nodes n WHERE ${whereSql}`;
  // A block sorts with its note (the note's sort value), right after the note itself.
  const order = `ORDER BY ${[...orderParts, ...unioned ? ["h.block_id IS NOT NULL, h.block_at, h.block_id"] : []].join(", ")}`;
  const countParams = [...params];
  const sql = `${hits}
    SELECT n.id, n.title, n.slug,
           -- An ISO 8601 instant (what JSON gives a Date everywhere else):
           -- timestamptz::text reads "2026-10-21 03:00:00.12+00", whose
           -- hour-only zone the calendar's date rule (@onden/markdown
           -- calendarDayOf) does not take, so a date column placed no row.
           ${isoInstantSql("n.created_at")} AS created_at,
           ${isoInstantSql("n.updated_at")} AS updated_at,
           ${unioned ? "h.block_id::text AS block_id, h.block_ref, h.label," : ""}
           count(*) OVER () AS total
      ${from}
     ${order}
     ${pageSql(page, params)}
  `;
  type Hit = { id: string; title: string; slug: string; created_at: string; updated_at: string; total: string; block_id?: string | null; block_ref?: string | null; label?: string | null };
  const fetched = await q<Hit>(sql, params);
  // An offset past the end returns no row to read the total from.
  const matched = fetched.rows.length > 0
    ? Number(fetched.rows[0]!.total)
    : page.offset === 0 ? 0 : Number((await q<{ total: string }>(
      // Same ORDER BY so every bound sort parameter is still referenced.
      `${hits} SELECT count(*) OVER () AS total ${from} ${order} LIMIT 1`, countParams,
    )).rows[0]?.total ?? 0);
  // A base's `limit` cuts the whole match, so the page holding the last allowed row is the last.
  const total = base?.cap === undefined ? matched : Math.min(matched, base.cap);
  const allowed = base?.cap === undefined ? fetched.rows : fetched.rows.slice(0, Math.max(0, total - page.offset));
  const paged = pageOf(allowed, page, total);

  // The asked-for columns, for the whole page in one query.
  const ids = paged.rows.map((r) => r.id);
  const shownFields = [...new Set(columns)].filter((f) => !(published && f === PLACE_ATTR));
  const builtIn = (f: string) => !base && BUILT_IN_FIELDS.has(f);
  const attrMap = new Map<string, Record<string, string>>();
  const attrFields = shownFields.filter((f) => !builtIn(f));
  if (ids.length > 0 && attrFields.length > 0) {
    const attrResult = await q<{ node_id: string; key: string; value: string }>(
      `SELECT node_id, key, value FROM node_attributes
        WHERE node_id = ANY($1::uuid[]) AND key = ANY($2::text[])`,
      [ids, attrFields],
    );
    for (const row of attrResult.rows) {
      const m = attrMap.get(row.node_id) ?? {};
      m[row.key] = row.value;
      attrMap.set(row.node_id, m);
    }
  }

  const rows: WorkspaceRow[] = paged.rows.map((r) => {
    const attrs: Record<string, string | null> = {};
    for (const f of shownFields) {
      attrs[f] = builtIn(f) ? (r as unknown as Record<string, string>)[f] ?? null : attrMap.get(r.id)?.[f] ?? null;
    }
    return {
      id: r.id, title: r.title, slug: r.slug, created_at: r.created_at, updated_at: r.updated_at, attributes: attrs,
      ...(r.block_id ? { block: { id: r.block_id, ref: r.block_ref ?? "", label: r.label ?? "" } } : {}),
    };
  });

  return { rows, count: rows.length, total, next: paged.next };
}

/** A sort with `of` (@onden/markdown QuerySort): an onden-base block's `order`, text compared by code point. */
function ownedSortSql(s: QuerySort, dir: "ASC" | "DESC", params: unknown[], published: boolean): string[] {
  if (s.of === "property") {
    return published && s.field === PLACE_ATTR ? [] : attributeSortSql(s.field, dir, params, "n", ' COLLATE "C"');
  }
  switch (s.field) {
    case "name": return [`n.title COLLATE "C" ${dir}`];
    case "id": return [`n.id ${dir}`];
    case "size": return [`char_length(${SHOWN_MARKDOWN_OF_N}) ${dir}`];
    // A note with no recorded change reads as "", before every time.
    case "mtime": return [`${published ? PUBLISHED_CHANGED_AT_SQL : CHANGED_AT_SQL} ${dir} NULLS ${dir === "ASC" ? "FIRST" : "LAST"}`];
    case "tags": return [`COALESCE((SELECT string_agg(t.title, ',' ORDER BY (t.tag_schema IS NULL), t.title)
      FROM node_tags nt JOIN content_nodes t ON t.id = nt.tag_id AND ${liveTagNodeSql("t")} WHERE nt.node_id = n.id), '') COLLATE "C" ${dir}`];
    case "links": return [`COALESCE((SELECT string_agg(l.m[1], ',' ORDER BY l.ord)
      FROM regexp_matches(${SHOWN_MARKDOWN_OF_N}, '${WIKILINK_SQL_PATTERN}', 'g') WITH ORDINALITY AS l(m, ord)), '') COLLATE "C" ${dir}`];
    default: return [];
  }
}

const isoInstantSql = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** ORDER BY keys for sorting by an attribute, shared by saved views and
 *  /api/query: the typed number, then the typed date, then the raw text (so a
 *  number field sorts 9 before 10). The number cast is regex-guarded and
 *  dates compare as ISO text, so a stray value never fails the query.
 *  Missing → last. */
function attributeSortSql(field: string, dir: "ASC" | "DESC", params: unknown[], alias: string, collate = ""): string[] {
  params.push(field);
  const keyIdx = params.length;
  return [
    `(SELECT ${numericValueSql("na")}
        FROM node_attributes na WHERE na.node_id = ${alias}.id AND na.key = $${keyIdx} LIMIT 1) ${dir} NULLS LAST`,
    // ISO dates sort chronologically as text, so no cast (a stray 2024-02-30
    // can't fail the query).
    `(SELECT CASE WHEN na.value_type = 'date' AND na.value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN na.value END
        FROM node_attributes na WHERE na.node_id = ${alias}.id AND na.key = $${keyIdx} LIMIT 1)${collate} ${dir} NULLS LAST`,
    `(SELECT value FROM node_attributes na WHERE na.node_id = ${alias}.id AND na.key = $${keyIdx} LIMIT 1)${collate} ${dir} NULLS LAST`,
  ];
}
