// Edge and pointer rows the sync channels ship, with the bootstrap's endpoint
// rules. Readability is filtered by the callers (delta.ts, membership.ts).

import { q } from "../../db.js";
import { db } from "../../dbKysely.js";
import { sql } from "kysely";
import { notATaskNodeSql } from "../tasksStore.js";
import { attributeColumnsSql, edgeColumnsSql, pointerColumnsSql } from "../syncProjection.js";
import type { AttributeDelta, NodeEdge, NotePointer } from "@onden/contract";
import { liveNodeSql } from "../../spine/nodeSql.js";
import { SIBLING_ORDER_P } from "../orderKeys.js";

/** Every attribute of the live notes among `ids`: what a note that comes (back) to a device travels with. The device
 *  drops a note's attribute rows with the note, and no ATTRIBUTE_* event says them again, so sending the node row alone
 *  leaves the note without its properties (and its 「不發布」) after the next page load. A task's attributes travel
 *  inside its task row. Readability is filtered by the caller. */
export async function noteAttributeRows(workspaceId: string, ids: string[]): Promise<AttributeDelta[]> {
  const { rows } = await sql<AttributeDelta>`
    SELECT ${sql.raw(attributeColumnsSql("na"))}
    FROM node_attributes na
    JOIN content_nodes n ON n.id = na.node_id AND ${sql.raw(liveNodeSql("n"))}
    WHERE na.workspace_id = ${workspaceId} AND na.node_id = ANY(${ids}::uuid[])
      AND ${sql.raw(notATaskNodeSql("n"))}`.execute(db);
  return rows;
}

/** Live edges touching `ids`, with the bootstrap's endpoint rule: both ends
 *  alive and neither a task node (bootstrap only returns non-task nodes, so a
 *  delta must not ship edges a cold start never has). Readability is filtered
 *  by the caller. */
export async function edgeRowsTouching(workspaceId: string, ids: string[]): Promise<NodeEdge[]> {
  const { rows } = await q<NodeEdge>(
    `SELECT ${edgeColumnsSql("e")} FROM node_edges e
     JOIN content_nodes s ON s.id = e.source_node_id AND ${liveNodeSql("s")} AND ${notATaskNodeSql("s")}
     JOIN content_nodes t ON t.id = e.target_node_id AND ${liveNodeSql("t")} AND ${notATaskNodeSql("t")}
     WHERE e.workspace_id = $1
       AND (e.source_node_id = ANY($2::uuid[]) OR e.target_node_id = ANY($2::uuid[]))`,
    [workspaceId, ids],
  );
  return rows;
}


/** Pointers placed under or pointing at `ids`, matching the bootstrap's shape and
 *  endpoint rules: a live non-task target, and a live parent unless at the root. */
export async function pointerRowsTouching(workspaceId: string, ids: string[]): Promise<NotePointer[]> {
  const res = await q<NotePointer>(
    `SELECT ${pointerColumnsSql("p")}
     FROM note_pointers p
     JOIN content_nodes t ON t.id = p.target_id AND ${liveNodeSql("t")} AND ${notATaskNodeSql("t")}
     LEFT JOIN content_nodes pa ON pa.id = p.parent_id
     WHERE p.workspace_id = $1
       AND (p.parent_id IS NULL OR (${liveNodeSql("pa")} AND ${notATaskNodeSql("pa")}))
       AND (p.target_id = ANY($2::uuid[]) OR p.parent_id = ANY($2::uuid[]))
     ORDER BY ${SIBLING_ORDER_P}`,
    [workspaceId, ids],
  );
  return res.rows;
}

/** A pointer reveals both endpoints, so both must be readable (root has none). */
export function readablePointer(row: NotePointer, readableSet: Set<string>): boolean {
  return readableSet.has(row.target_id) && (row.parent_id === null || readableSet.has(row.parent_id));
}
