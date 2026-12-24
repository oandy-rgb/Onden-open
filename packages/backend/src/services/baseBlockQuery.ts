// An onden-base block as the server reads it: the block's text → the workspace query that selects the same notes
// (@onden/markdown baseQuery, the same leaf grammar the app's offline evaluator reads) → runWorkspaceQuery. The app's
// live block (POST /api/query) and what a publish freezes (modules/website/publishing/queryBlocks.ts) both come
// through here.

import { isTitleColumn, parseBaseSpec, type BaseSpec, type ViewDef } from "@onden/markdown";
import { baseQuery } from "@onden/markdown/base-query";
import { QUERY_PAGE_MAX, type QueryMatch, type QueryPage } from "@onden/markdown/contract";
import { z } from "zod";
import type { ActorCtx } from "../types.js";
import { runWorkspaceQuery, type QueryResult } from "./collectionViewQuery.js";

export const baseBlockSchema = z.object({
  /** The block's text (how long a block may be is baseView's answer, so it can say so). */
  base: z.string().max(200_000),
  /** `this` in a filter: the title of the note the block is in. */
  this: z.string().max(1_000).optional(),
  limit: z.number().int().min(1).max(QUERY_PAGE_MAX).optional(),
  offset: z.number().int().min(0).max(1_000_000).optional(),
}).strict();

/** The most a block may ask: the server runs it again for every reader after every change. */
const BASE_LIMITS = { chars: 20_000, conditions: 100, depth: 20, linkNames: 10 };

/** A block that can't be run: its YAML does not parse, it names no view, or it asks more than BASE_LIMITS. */
type BaseProblem = { problem: "unreadable"; detail: string } | { problem: "no_view" } | { problem: "too_big" };

function withinLimits(match: QueryMatch | undefined): boolean {
  const links = new Set<string>();
  let conditions = 0;
  const walk = (m: QueryMatch, depth: number): boolean => {
    if (depth > BASE_LIMITS.depth) return false;
    const items = "all" in m ? m.all : "any" in m ? m.any : "none" in m ? m.none : null;
    if (items) return items.every((item) => walk(item, depth + 1));
    if ("linksTo" in m) links.add(m.linksTo);
    return ++conditions <= BASE_LIMITS.conditions && links.size <= BASE_LIMITS.linkNames;
  };
  return !match || walk(match, 0);
}

/** The block's first view, or why it has none. */
export function baseView(source: string): { spec: BaseSpec; view: ViewDef } | BaseProblem {
  if (source.length > BASE_LIMITS.chars) return { problem: "too_big" };
  let spec: BaseSpec;
  try {
    spec = parseBaseSpec(source);
  } catch (e) {
    return { problem: "unreadable", detail: (e as Error).message };
  }
  const view = spec.views[0];
  if (!view) return { problem: "no_view" };
  return withinLimits(baseQuery(spec, view, { limit: 1, offset: 0 }).match) ? { spec, view } : { problem: "too_big" };
}

/** One page of the notes the block's view lists that `actor` may read; each row's `attributes` holds the properties the
 *  view shows. `within`/`published`: a publish's frozen list (runWorkspaceQuery). */
export async function runBaseBlock(
  actor: ActorCtx | null, workspaceId: string, { spec, view }: { spec: BaseSpec; view: ViewDef }, page: QueryPage,
  { thisTitle, within, published }: { thisTitle?: string; within?: readonly string[]; published?: boolean } = {},
): Promise<QueryResult> {
  return runWorkspaceQuery(actor, workspaceId, baseQuery(spec, view, page, thisTitle), {
    columns: (view.order ?? []).filter((key) => !isTitleColumn(key)),
    base: { cap: view.limit !== undefined && view.limit > 0 ? Math.floor(view.limit) : undefined },
    within, published,
  });
}
