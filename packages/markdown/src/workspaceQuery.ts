// The one query spec: "which notes, filtered how, in what order, which page"
// (docs/architecture/workspace-query.md). It is data — the server's SQL is the
// only thing that runs it (backend services/collectionViewQuery.ts
// runWorkspaceQuery). Served from `@onden/markdown/contract`. The saved-view
// settings and the onden-query block each produce their own shape today;
// queryFromView / queryFromQueryBlock turn either into this one without losing
// anything the server reads.
//
//   const query = queryFromView({ tagId }, view, { limit: 200, offset: 0 });
//   const page = await runWorkspaceQuery(actor, workspaceId, query, { columns });
//
// Reading rules a spec can count on, whoever runs it:
//   - It only narrows: the rows are always the spec's ∩ what the reader may read.
//   - A bare date (YYYY-MM-DD) in eq/ne/lt/lte/gt/gte against a date (updated_at,
//     created_at, a date property) means the workspace's day — its time zone
//     and the hour the day starts — not an instant: `updated_at eq 2026-11-14`
//     is every edit of that day.
//   - Filters compose with AND; no sort = by title, then id.

import { FILTER_OP_NAMES, isSystemAttr, type FilterOpName } from "./sharedContract.js";
import { isUuid } from "./uuid.js";

/** Where the rows come from. */
export type QuerySource =
  /** Every listed note of the workspace. */
  | { kind: "workspace" }
  /** A tag's members: the tag, its child tags and the tags that extend it (the server's memberTagIds). */
  | { kind: "tag"; tagId: string }
  /** Members of any tag named one of `names` (case-insensitive; every tag with that name): what an onden-query block's `tags:` says. */
  | { kind: "tagNamed"; names: string[] }
  /** Notes under `rootId`: its children, or every note below it. */
  | { kind: "subtree"; rootId: string; depth: "children" | "all" };

/** One comparison: `field` is a built-in column (BUILT_IN_FIELDS) or a property name. */
export type QueryFilter = { field: string; op: FilterOpName; value?: string };
export type QuerySort = { field: string; dir: "asc" | "desc" };
/** Offset paging: `limit` rows starting at row `offset` (0-based). */
export type QueryPage = { limit: number; offset: number };

export type WorkspaceQuery = {
  source: QuerySource;
  /** All must hold (AND). */
  filters: QueryFilter[];
  /** In order; empty = by title, then id. Equal keys always end on the id, so pages neither repeat nor skip. */
  sorts: QuerySort[];
  page: QueryPage;
};

/** Most rows one page may ask for. */
export const QUERY_PAGE_MAX = 500;
/** Deepest offset a page may start at (backend services/paging.ts MAX_OFFSET is this). */
export const QUERY_OFFSET_MAX = 1_000_000;

export type QueryProblem =
  | "not_an_object" | "unknown_key" | "bad_source" | "bad_filter" | "bad_sort" | "bad_page";

/** The spec `input` holds, or why it holds none. Unknown keys are refused, never ignored: a dropped
 *  key would widen the query. */
export function parseWorkspaceQuery(input: unknown): { ok: true; query: WorkspaceQuery } | { ok: false; problem: QueryProblem; detail: string } {
  const bad = (problem: QueryProblem, detail: string) => ({ ok: false as const, problem, detail });
  if (!isRecord(input)) return bad("not_an_object", "query");
  const extra = Object.keys(input).find((k) => !["source", "filters", "sorts", "page"].includes(k));
  if (extra !== undefined) return bad("unknown_key", extra);

  const source = readSource(input.source);
  if (!source) return bad("bad_source", "source");

  const filters: QueryFilter[] = [];
  if (!Array.isArray(input.filters)) return bad("bad_filter", "filters");
  for (const [i, f] of input.filters.entries()) {
    if (!isRecord(f) || !onlyKeys(f, ["field", "op", "value"]) || typeof f.field !== "string" || f.field === ""
      || !(FILTER_OP_NAMES as readonly unknown[]).includes(f.op) || (f.value !== undefined && typeof f.value !== "string")) {
      return bad("bad_filter", `filters[${i}]`);
    }
    filters.push({ field: f.field, op: f.op as FilterOpName, ...(f.value === undefined ? {} : { value: f.value }) });
  }

  const sorts: QuerySort[] = [];
  if (!Array.isArray(input.sorts)) return bad("bad_sort", "sorts");
  for (const [i, s] of input.sorts.entries()) {
    if (!isRecord(s) || !onlyKeys(s, ["field", "dir"]) || typeof s.field !== "string" || s.field === "" || (s.dir !== "asc" && s.dir !== "desc")) {
      return bad("bad_sort", `sorts[${i}]`);
    }
    sorts.push({ field: s.field, dir: s.dir });
  }

  const page = input.page;
  if (!isRecord(page) || !onlyKeys(page, ["limit", "offset"]) || !isWhole(page.limit, 1, QUERY_PAGE_MAX) || !isWhole(page.offset, 0, QUERY_OFFSET_MAX)) {
    return bad("bad_page", "page");
  }
  return { ok: true, query: { source, filters, sorts, page: { limit: page.limit as number, offset: page.offset as number } } };
}

function readSource(s: unknown): QuerySource | null {
  if (!isRecord(s)) return null;
  switch (s.kind) {
    case "workspace":
      return onlyKeys(s, ["kind"]) ? { kind: "workspace" } : null;
    case "tag":
      return onlyKeys(s, ["kind", "tagId"]) && typeof s.tagId === "string" && isUuid(s.tagId) ? { kind: "tag", tagId: s.tagId } : null;
    case "tagNamed":
      return onlyKeys(s, ["kind", "names"]) && Array.isArray(s.names) && s.names.length > 0
        && s.names.every((n) => typeof n === "string" && n.trim() !== "")
        ? { kind: "tagNamed", names: [...s.names as string[]] } : null;
    case "subtree":
      return onlyKeys(s, ["kind", "rootId", "depth"]) && typeof s.rootId === "string" && isUuid(s.rootId)
        && (s.depth === "children" || s.depth === "all")
        ? { kind: "subtree", rootId: s.rootId, depth: s.depth } : null;
    default:
      return null;
  }
}

// ── the two shapes in use today ─────────────────────────────────────────────

/** The query half of a saved view (its stored `filters` and `sorts`; layout, columns and grouping are the view's own). */
export type ViewQueryConfig = { filters?: readonly QueryFilter[] | null; sorts?: readonly QuerySort[] | null };

/** A saved view as a spec: a tag's view lists the tag's members, a note's view the note's children. */
export function queryFromView(source: { tagId: string } | { parentId: string }, view: ViewQueryConfig, page: QueryPage): WorkspaceQuery {
  return {
    source: "tagId" in source ? { kind: "tag", tagId: source.tagId } : { kind: "subtree", rootId: source.parentId, depth: "children" },
    filters: (view.filters ?? []).map((f) => ({ field: f.field, op: f.op, ...(f.value === undefined ? {} : { value: f.value }) })),
    sorts: (view.sorts ?? []).map((s) => ({ field: s.field, dir: s.dir === "desc" ? "desc" : "asc" })),
    page: { limit: page.limit, offset: page.offset },
  };
}

/** What an onden-query block sends (backend nodeQuerySchema; parseQuerySpec builds it from the block's text). */
export type QueryBlockBody = {
  tags?: string[];
  where?: Record<string, string | { op: FilterOpName; value?: string }>;
  sort?: string;
  limit?: number;
  offset?: number;
  include_blocks?: boolean;
};

/** A block's page when it names none. */
export const QUERY_BLOCK_PAGE = { default: 50, max: 200 } as const;

/** An onden-query block as a spec. `tags` (any of them) → tagNamed, none → the workspace; a bare `where`
 *  value is eq; `sort: -x` is x descending. Two things the block says carry no information of their own:
 *  `include_blocks` (ignored since 2026-11-09) and a `_` key in `where`, which names no property (the server
 *  has always dropped it). Whether block nodes are listed follows from the spec itself — a tag source and no
 *  filters — so it needs no field. */
export function queryFromQueryBlock(body: QueryBlockBody): WorkspaceQuery {
  const names = body.tags ?? [];
  const filters: QueryFilter[] = Object.entries(body.where ?? {})
    .filter(([field]) => !isSystemAttr(field))
    .map(([field, clause]) => typeof clause === "string"
      ? { field, op: "eq", value: clause }
      : { field, op: clause.op, ...(clause.value === undefined ? {} : { value: clause.value }) });
  const desc = body.sort?.startsWith("-") ?? false;
  const sortField = desc ? body.sort!.slice(1) : body.sort ?? "";
  return {
    source: names.length > 0 ? { kind: "tagNamed", names: [...names] } : { kind: "workspace" },
    filters,
    sorts: sortField ? [{ field: sortField, dir: desc ? "desc" : "asc" }] : [],
    page: { limit: body.limit ?? QUERY_BLOCK_PAGE.default, offset: body.offset ?? 0 },
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function onlyKeys(o: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(o).every((k) => keys.includes(k));
}
function isWhole(v: unknown, min: number, max: number): boolean {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}
