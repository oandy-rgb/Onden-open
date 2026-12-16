import { describe, expect, it } from "vitest";
import { FILTER_OP_NAMES } from "./sharedContract.js";
import { parseQuerySpec } from "./queryBlocks.js";
import {
  parseWorkspaceQuery, queryFromQueryBlock, queryFromView, QUERY_OFFSET_MAX, QUERY_PAGE_MAX,
  type QueryBlockBody, type QueryFilter, type QuerySort, type WorkspaceQuery,
} from "./workspaceQuery.js";

const TAG = "0b0e7a52-6d1c-4a43-9d6e-2a3f2b6c1f10";
const NOTE = "5f1d2c3b-4a5e-4f60-8a71-9b8c7d6e5f40";
const page = { limit: 200, offset: 0 };

/** The reverse of queryFromQueryBlock, written here only to show nothing the server reads is lost. */
function bodyOf(query: WorkspaceQuery): QueryBlockBody {
  const body: QueryBlockBody = {};
  if (query.source.kind === "tagNamed") body.tags = query.source.names;
  if (query.filters.length > 0) body.where = Object.fromEntries(query.filters.map((f) => [f.field, { op: f.op, ...(f.value === undefined ? {} : { value: f.value }) }]));
  if (query.sorts[0]) body.sort = `${query.sorts[0].dir === "desc" ? "-" : ""}${query.sorts[0].field}`;
  body.limit = query.page.limit;
  body.offset = query.page.offset;
  return body;
}
/** A block body with its bare where-values spelled out as eq clauses (the one sugar the spec does not keep). */
function desugared(body: QueryBlockBody): QueryBlockBody {
  const where = body.where && Object.fromEntries(Object.entries(body.where).map(([k, v]) => [k, typeof v === "string" ? { op: "eq" as const, value: v } : v]));
  return { ...(body.tags?.length ? { tags: body.tags } : {}), ...(where && Object.keys(where).length ? { where } : {}), ...(body.sort ? { sort: body.sort } : {}), limit: body.limit ?? 50, offset: body.offset ?? 0 };
}

describe("queryFromView: a saved view's settings, without loss", () => {
  const filters: QueryFilter[] = [
    ...FILTER_OP_NAMES.map((op, i) => ({ field: i % 2 ? "updated_at" : "pages", op, value: `v${i}` })),
    { field: "status", op: "empty" }, // no value at all stays no value
  ];
  const sorts: QuerySort[] = [{ field: "due", dir: "desc" }, { field: "title", dir: "asc" }, { field: "sort_order", dir: "desc" }];

  it("a tag's view: the tag's members, every filter and sort in order, the page as asked", () => {
    const query = queryFromView({ tagId: TAG }, { filters, sorts }, { limit: 37, offset: 74 });
    expect(query).toEqual({ source: { kind: "tag", tagId: TAG }, filters, sorts, page: { limit: 37, offset: 74 } });
    expect(parseWorkspaceQuery(query)).toEqual({ ok: true, query });
  });

  it("a note's view: the note's children", () => {
    const query = queryFromView({ parentId: NOTE }, { filters: [], sorts: [] }, page);
    expect(query.source).toEqual({ kind: "subtree", rootId: NOTE, depth: "children" });
    expect(parseWorkspaceQuery(query).ok).toBe(true);
  });

  it("a view stored before filters or sorts existed (null) is the empty list, not an error", () => {
    expect(queryFromView({ tagId: TAG }, { filters: null, sorts: undefined }, page)).toMatchObject({ filters: [], sorts: [] });
  });
});

describe("queryFromQueryBlock: an onden-query block, without loss", () => {
  const bodies: QueryBlockBody[] = [
    {},
    { tags: ["reading"] },
    { tags: ["課程", "Reading"], where: { status: "done" }, sort: "-updated_at", limit: 20, offset: 40 },
    { where: { year: { op: "gte", value: "2020" }, note: { op: "nempty" } }, sort: "year" },
    { tags: ["x"], sort: "-sort_order", limit: 200 },
  ];

  it.each(bodies.map((b) => [JSON.stringify(b), b] as const))("%s → spec → back is the same block", (_label, body) => {
    const query = queryFromQueryBlock(body);
    expect(parseWorkspaceQuery(query)).toEqual({ ok: true, query });
    expect(bodyOf(query)).toEqual(desugared(body));
  });

  it("from the block's own text: tags (and the singular alias), bare where-values as eq, -sort as descending", () => {
    const parsed = parseQuerySpec("tag: #課程, reading\nwhere:\n  status: done\nsort: -due\nlimit: 10");
    expect(parsed.ok).toBe(true);
    const query = queryFromQueryBlock((parsed as { spec: QueryBlockBody }).spec);
    expect(query).toEqual({
      source: { kind: "tagNamed", names: ["課程", "reading"] },
      filters: [{ field: "status", op: "eq", value: "done" }],
      sorts: [{ field: "due", dir: "desc" }],
      page: { limit: 10, offset: 0 },
    });
  });

  it("no tags is the whole workspace; the defaults are the block's (50 rows from 0)", () => {
    expect(queryFromQueryBlock({})).toEqual({ source: { kind: "workspace" }, filters: [], sorts: [], page: { limit: 50, offset: 0 } });
  });

  it("drops only what the server never read: a `_` key and include_blocks", () => {
    const query = queryFromQueryBlock({ tags: ["a"], where: { _task_status: "done", status: "open" }, include_blocks: true });
    expect(query.filters).toEqual([{ field: "status", op: "eq", value: "open" }]);
    expect(query).not.toHaveProperty("include_blocks");
  });
});

describe("parseWorkspaceQuery: refuses rather than widens", () => {
  const ok: WorkspaceQuery = { source: { kind: "workspace" }, filters: [], sorts: [], page };

  it("every source kind it knows", () => {
    for (const source of [
      { kind: "workspace" }, { kind: "tag", tagId: TAG }, { kind: "tagNamed", names: ["a"] },
      { kind: "subtree", rootId: NOTE, depth: "children" }, { kind: "subtree", rootId: NOTE, depth: "all" },
    ]) expect(parseWorkspaceQuery({ ...ok, source }).ok, JSON.stringify(source)).toBe(true);
  });

  it.each([
    ["an unknown top-level key (would be ignored, so the query widens)", { ...ok, tag: "x" }, "unknown_key"],
    ["a source without kind", { ...ok, source: { tagId: TAG } }, "bad_source"],
    ["a tag id that is no uuid", { ...ok, source: { kind: "tag", tagId: "x" } }, "bad_source"],
    ["no tag names (would list every note)", { ...ok, source: { kind: "tagNamed", names: [] } }, "bad_source"],
    ["a blank tag name", { ...ok, source: { kind: "tagNamed", names: [" "] } }, "bad_source"],
    ["an extra source key", { ...ok, source: { kind: "workspace", tagId: TAG } }, "bad_source"],
    ["a subtree without depth", { ...ok, source: { kind: "subtree", rootId: NOTE } }, "bad_source"],
    ["an unknown operator", { ...ok, filters: [{ field: "a", op: "like", value: "x" }] }, "bad_filter"],
    ["a filter without a field", { ...ok, filters: [{ field: "", op: "eq", value: "x" }] }, "bad_filter"],
    ["a number as a filter value", { ...ok, filters: [{ field: "a", op: "eq", value: 5 }] }, "bad_filter"],
    ["filters missing", { source: ok.source, sorts: [], page }, "bad_filter"],
    ["a sort direction that is neither", { ...ok, sorts: [{ field: "a", dir: "up" }] }, "bad_sort"],
    ["limit 0", { ...ok, page: { limit: 0, offset: 0 } }, "bad_page"],
    ["limit past the most", { ...ok, page: { limit: QUERY_PAGE_MAX + 1, offset: 0 } }, "bad_page"],
    ["a negative offset", { ...ok, page: { limit: 1, offset: -1 } }, "bad_page"],
    ["an offset past the deepest", { ...ok, page: { limit: 1, offset: QUERY_OFFSET_MAX + 1 } }, "bad_page"],
    ["a fractional limit", { ...ok, page: { limit: 1.5, offset: 0 } }, "bad_page"],
  ])("%s", (_label, input, problem) => {
    expect(parseWorkspaceQuery(input)).toMatchObject({ ok: false, problem });
  });

  it("the edges themselves pass", () => {
    expect(parseWorkspaceQuery({ ...ok, page: { limit: QUERY_PAGE_MAX, offset: QUERY_OFFSET_MAX } }).ok).toBe(true);
    expect(parseWorkspaceQuery({ ...ok, page: { limit: 1, offset: 0 } }).ok).toBe(true);
  });
});
