import { NODE_TYPE } from "@onden/markdown/contract";

/** SQL predicates over `content_nodes` that were written out in hundreds of queries. `alias` is a trusted
 *  table alias from the calling query, never request input; omit it when the query has no alias.
 *  Each returns the text the queries used to spell (liveNodeSql adds the 4.9 view to it), so a query's plan and its partial-index
 *  match do not change. (`spaces` has its own `deleted_at`; this is not for it.) */
const column = (alias: string | undefined, name: string): string => (alias ? `${alias}.${name}` : name);

/** The node is not in the trash: nobody deleted it (`deleted_at`, the `deleted` unit), and it is not under a note in the trash by the 4.9 view (`trashed_with`,
 *  migration 300: a note made or moved under a note another device put in the trash, before that device saw it, is in the trash with it). The first term
 *  alone is the predicate of the partial indexes, and this implies it, so a query's index match does not change. */
export function liveNodeSql(alias?: string): string {
  return `(${column(alias, "deleted_at")} IS NULL AND ${column(alias, "trashed_with")} IS NULL)`;
}
/** The node is in the trash: deleted, or in the trash with a note above it (the 4.9 view). Exactly `NOT liveNodeSql`. */
export function trashedNodeSql(alias?: string): string {
  return `(${column(alias, "deleted_at")} IS NOT NULL OR ${column(alias, "trashed_with")} IS NOT NULL)`;
}
/** The node holds its place in the unique indexes of live notes (slug, reserved role, a class tag's title: `WHERE deleted_at IS NULL`). Those follow the
 *  deletion a person wrote, not the 4.9 view: a note in the trash only by the view still holds its slug, so it comes back with the same address. */
export function holdsUniqueKeysSql(alias?: string): string {
  return `${column(alias, "deleted_at")} IS NULL`;
}
/** The node is a tag definition. */
export function tagNodeSql(alias?: string): string {
  return `${column(alias, "node_type")} = '${NODE_TYPE.tag}'`;
}
/** The node is not a tag definition (a note or a canvas). */
export function notTagNodeSql(alias?: string): string {
  return `${column(alias, "node_type")} <> '${NODE_TYPE.tag}'`;
}
/** The node is a tag definition that is not in the trash (the pair most tag reads start from). */
export function liveTagNodeSql(alias?: string): string {
  return `${tagNodeSql(alias)} AND ${liveNodeSql(alias)}`;
}

/** The space a node without one counts as in the unique slug index (migration 099 content_nodes_space_slug_uq keys `COALESCE(space_id, NO_SPACE)`; a tag has
 *  no space: content_nodes_derive_space). A query spells that expression with this constant to be answered by the index (spine/noteSlugs.ts freeSlug,
 *  services/wikilinkEdges.ts linkCandidatesSql; issue #2021: as `space_id IS NOT DISTINCT FROM $n` it read every live note of the workspace). */
export const NO_SPACE = "00000000-0000-0000-0000-000000000000";
