// Run filters and sorts over a tag's members or a note's children through the one executor (runWorkspaceQuery, what
// onden-query and onden-base blocks run on), for the tests that pin its filter, sort and paging rules.
import { runWorkspaceQuery, type QueryResult } from "../../services/collectionViewQuery.js";
import type { FilterClause } from "../../services/filter/index.js";
import type { ActorCtx } from "../../types.js";

export type SortClause = { field: string; dir: "asc" | "desc" };
export type RunOptions = ({ tagId: string; parentId?: never } | { parentId: string; tagId?: never }) & {
  actor: ActorCtx | null;
  workspaceId: string;
  filters: FilterClause[];
  sorts: SortClause[];
  visibleFields: string[];
  limit?: number;
  offset?: number;
  within: readonly string[] | null;
};

export function runFilteredQuery(opts: RunOptions): Promise<QueryResult> {
  return runWorkspaceQuery(opts.actor, opts.workspaceId, {
    source: opts.parentId !== undefined ? { kind: "subtree", rootId: opts.parentId, depth: "children" } : { kind: "tag", tagId: opts.tagId },
    filters: opts.filters,
    sorts: opts.sorts,
    page: { limit: opts.limit ?? 200, offset: opts.offset ?? 0 },
  }, { columns: opts.visibleFields, within: opts.within, published: false });
}
