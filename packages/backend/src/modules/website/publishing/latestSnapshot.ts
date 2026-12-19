// The one place the latest publish snapshot is read for a question about its
// notes, so "which snapshot is the site" and "what was taken down since" are
// written once (the whole-site read, servedSite.loadServedSite, cuts the same
// snapshot down to the served notes itself). Guarded by
// test/guards/publishSnapshotReads.guard.test.ts.

import { sql, type RawBuilder } from "kysely";
import { db } from "../../../dbKysely.js";
import type { PayloadEdge, PayloadNode } from "./siteDiff.js";

/** The latest snapshot of `workspaceId` as a one-row source (`id`, `payload`; no row when never published):
 *  `FROM ${latestSnapshotRow(ws)} p`. */
export function latestSnapshotRow(workspaceId: string): RawBuilder<unknown> {
  return sql`(SELECT id, payload, created_at FROM publish_snapshots WHERE workspace_id = ${workspaceId} ORDER BY created_at DESC LIMIT 1)`;
}

/** Carry only public release dates, never earlier text. A gap in publication or a
 * takedown ends the chain, even if the note is eligible again at the next publish. */
export async function carryReleaseDates(workspaceId: string, nodes: PayloadNode[]): Promise<void> {
  const previous = await sql<{ id: string; dates: string[] }>`
    SELECT n->>'id' AS id, ARRAY[l.created_at::text] || ARRAY(
      SELECT jsonb_array_elements_text(coalesce(n->'previous_releases', '[]'::jsonb)) LIMIT 18
    ) AS dates
    FROM ${latestSnapshotRow(workspaceId)} l, jsonb_array_elements(l.payload->'nodes') n
    WHERE NOT (coalesce(l.payload->'taken_down', '[]'::jsonb) @> to_jsonb(n->>'id'))`.execute(db);
  const byNote = new Map(previous.rows.map(row => [row.id, row.dates]));
  for (const node of nodes) {
    const dates = byNote.get(node.id);
    if (dates) node.previous_releases = dates.map(date => new Date(date).toISOString());
  }
}

/** Its payload alone, as a scalar. */
export function latestSnapshotPayload(workspaceId: string): RawBuilder<unknown> {
  return sql`(SELECT payload FROM ${latestSnapshotRow(workspaceId)} l)`;
}

/** The latest snapshot's copy of `nodeId` with the ids of its pages and the
 *  edges the note is an end of, cut down in the database (the payload of a
 *  large site is tens of MB). Null: the latest snapshot does not carry the
 *  note, or it was taken down since (takenDown.ts). What a note's address
 *  (servedSite.publishedUrlFor) and its site status (noteSiteState) both read.
 *
 *  The payload is one large TOASTed value, and every operator applied to the
 *  column fetches and decompresses all of it again. So the inner query takes
 *  `nodes`, `edges` and the takedown test out of it once (OFFSET 0 keeps the
 *  planner from folding them back into each use), and the outer one walks the
 *  two arrays with jsonpath instead of expanding them into rows. A connection
 *  keeps what a query made it allocate, so this is also what each pooled
 *  connection holds afterwards (docs/agents/peer-test-centre.md, 記憶體). */
export async function storedNote(workspaceId: string, nodeId: string) {
  const row = (await sql<{ node: PayloadNode | null; ids: string[]; edges: PayloadEdge[] }>`
    SELECT CASE WHEN s.taken_down THEN NULL ELSE jsonb_path_query_first(s.nodes, '$[*] ? (@.id == $id)', s.vars) END AS node,
           jsonb_path_query_array(s.nodes, '$[*].id') AS ids,
           jsonb_path_query_array(s.edges, '$[*] ? (@.source_node_id == $id || @.target_node_id == $id)', s.vars) AS edges
      FROM (SELECT coalesce(l.payload->'nodes', '[]'::jsonb) AS nodes,
                   coalesce(l.payload->'edges', '[]'::jsonb) AS edges,
                   coalesce(l.payload->'taken_down', '[]'::jsonb) @> to_jsonb(${nodeId}::text) AS taken_down,
                   jsonb_build_object('id', ${nodeId}::text) AS vars
              FROM ${latestSnapshotRow(workspaceId)} l
            OFFSET 0) s`.execute(db)).rows[0];
  return row?.node ? { node: row.node, ids: new Set(row.ids), edges: row.edges } : null;
}
