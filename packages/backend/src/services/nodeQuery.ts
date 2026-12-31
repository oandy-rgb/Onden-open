// Query block — Dataview-inspired inline querying of the workspace.
//
// Accepts a small JSON spec (the frontend's onden-query code block parses
// a YAML-ish syntax into this shape) and returns matching nodes:
//
//   tags  — array of tag names (case-insensitive, as Bases' file.hasTag);
//           matches nodes carrying at least one
//   where — object whose values are EITHER a bare string (equality sugar,
//           the legacy shape) OR a { op, value } clause. Operators are the
//           shared filter compiler's set: eq/ne/contains/empty/nempty plus
//           the range ops gt/gte/lt/lte (so year>=2020 / overdue-before-today
//           are expressible). Always the same compiler as runWorkspaceQuery — one
//           operator dialect, not a 2nd.
//   sort  — sort field; "-prefix" for descending. Built-in columns sort
//           directly; any other field sorts by that node_attribute value
//           (missing → last). Parameterised — never a SQL fragment.
//   limit — capped at 200 server-side regardless of request
//   offset — skip N rows. The answer is a Page (services/paging.ts):
//           { rows, total, next } — `total` counts every match,
//           `next` is the next page's offset or null.
//   block nodes (docs/architecture/block-nodes.md §9) — a tag query lists,
//           in the same rows, the block nodes that carry one of the tags in
//           their own `{…}` (a row with `block`: its note's id, title and
//           slug, and the block's id, ref and label), each right after its
//           note's place in the sort. They page and count with the notes. Not
//           when `where` is given: a block has no fields. A block takes no tag
//           from the block above or its note, as a note takes none from its
//           parent.
//   include_blocks — accepted and ignored: it asked for blocks that inherit a
//           tag, and since 2026-11-09 none do. A page still open from before
//           sends it.
//
// Unknown keys are refused (400), never ignored: `{ tag: "x" }` used to be
// stripped and the query listed every note.
//
// All filters compose with AND. Hidden nodes, tag definitions and system
// machinery (reservedNodes.LISTED_NODE_SQL — class_tag rows, source_type
// 'system') are excluded. The query is
// strictly read-only — no parameter accepts SQL fragments.

// (Depth audit D13: the query moved verbatim from routes/query.ts, which
// parses the body with nodeQuerySchema and answers runNodeQuery's result.)

import { FILTER_OP_NAMES } from "@onden/markdown";
import { QUERY_BLOCK_PAGE, queryFromQueryBlock, type QueryBlockBody } from "@onden/markdown/contract";
import { z } from "zod";
import type { ActorCtx } from "../types.js";
import { runWorkspaceQuery, type QueryBlockRef } from "./collectionViewQuery.js";

// A where-value is either a bare string (eq sugar, legacy shape the
// onden-query block still emits) or a { op, value } clause object.
const clauseSchema = z.union([
  z.string(),
  z.object({
    op: z.enum(FILTER_OP_NAMES),
    value: z.string().optional(),
  }),
]);

export const nodeQuerySchema = z.object({
  tags: z.array(z.string()).optional(),
  where: z.record(z.string(), clauseSchema).optional(),
  sort: z.string().optional(),
  limit: z.number().int().min(1).max(QUERY_BLOCK_PAGE.max).optional(),
  offset: z.number().int().min(0).max(100_000).optional(),
  include_blocks: z.boolean().optional(),
}).strict() satisfies z.ZodType<QueryBlockBody>; // the block's body as the shared contract writes it (queryFromQueryBlock)

export type NodeQuery = z.infer<typeof nodeQuerySchema>;

type QueryBlockNote = { id: string; title: string; slug: string; updated_at: string; block?: QueryBlockRef };

/** One page of the notes `body` asks for, bounded by `actor`'s read set:
 *  the block as a query (queryFromQueryBlock) through runWorkspaceQuery, with
 *  the block nodes that carry its tags unless it has a `where`. `within`: a
 *  published page's frozen result lists only these notes; null otherwise
 *  (D113, publishing/queryBlocks.ts). */
export async function runNodeQuery(
  actor: ActorCtx | null, workspaceId: string, body: NodeQuery, { within }: { within: readonly string[] | null },
): Promise<{ rows: QueryBlockNote[]; total: number; next: number | null }> {
  const { rows, total, next } = await runWorkspaceQuery(actor, workspaceId, queryFromQueryBlock(body), {
    within, blocks: !body.where, published: false,
  });
  return {
    rows: rows.map(({ id, title, slug, updated_at, block }) => ({ id, title, slug, updated_at, ...(block ? { block } : {}) })),
    total, next,
  };
}
