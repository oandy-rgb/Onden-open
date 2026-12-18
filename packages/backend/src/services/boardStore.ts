import { randomUUID } from "node:crypto";
import { pool, requireTransaction } from "../db.js";
import { readableScopeSql } from "./readPolicy.js";
import { spaceScopeSql } from "../spine/spaceScope.js";
import { insertView } from "./functionRefs.js";
import { WHITEBOARD_LAYOUT } from "./viewLayouts.js";
import { sql } from "kysely";
import { db, numberedSql } from "../dbKysely.js";
import type { BoardCardPatch } from "@onden/contract";
import type { ActorCtx } from "../types.js";
import { liveNodeSql } from "../spine/nodeSql.js";
import { isTag } from "@onden/markdown/contract";

// Board layout storage — the one writer of each piece (W23):
//   • node_positions: a node's placement per surface (the note or tag whose
//     board it is, or 'graph' for the global force-graph). setNodePosition is the only upsert
//     (routes/boards.ts for board cards, PUT /nodes/:id/position for 'graph').
//   • a board's section frames, in the board node's '_canvas_sections'
//     attribute: readSections / writeSections.
// Reads of placements are filtered to what the actor can read, so a hidden
// card's id and position never leave. Positions are UI/layout state, not
// semantic — they emit no domain events of their own (a drag must not spam
// the event log); the board write that carries them does.

export type Position = {
  x: number;
  y: number;
  width?: number | null;
  height?: number | null;
  color?: string | null;
  folded?: boolean;
  subCanvasId?: string | null;
};

export type SurfacePosition = Position & { nodeId: string };

const POSITION_COLUMNS = ["np.node_id", "np.x", "np.y", "np.width", "np.height", "np.color", "np.folded", "np.sub_canvas_id"] as const;

/** Upsert one node's position on a surface. */
export async function setNodePosition(
  workspaceId: string,
  nodeId: string,
  surface: string,
  pos: Position,
): Promise<void> {
  await db.insertInto("node_positions")
    .values({
      node_id: nodeId, surface, x: pos.x, y: pos.y, width: pos.width ?? null, height: pos.height ?? null,
      color: pos.color ?? null, folded: pos.folded ?? false, sub_canvas_id: pos.subCanvasId ?? null,
      workspace_id: workspaceId, updated_at: sql<Date>`now()`,
    })
    .onConflict((oc) => oc.columns(["node_id", "surface"]).doUpdateSet((eb) => ({
      x: eb.ref("excluded.x"), y: eb.ref("excluded.y"), width: eb.ref("excluded.width"), height: eb.ref("excluded.height"),
      color: eb.ref("excluded.color"), folded: eb.ref("excluded.folded"), sub_canvas_id: eb.ref("excluded.sub_canvas_id"),
      updated_at: sql<Date>`now()`,
    })))
    .execute();
}

/** Apply a card's changed fields on a board: absent fields stay as stored, `null` clears. A card
 *  with no stored placement is created only when the patch has both x and y (never a card without
 *  a place); otherwise there is nothing to change and nothing is written. */
export async function patchNodePosition(
  workspaceId: string, nodeId: string, surface: string, patch: BoardCardPatch,
): Promise<void> {
  const changed = {
    ...(patch.x !== undefined ? { x: patch.x } : {}),
    ...(patch.y !== undefined ? { y: patch.y } : {}),
    ...(patch.width !== undefined ? { width: patch.width } : {}),
    ...(patch.height !== undefined ? { height: patch.height } : {}),
    ...(patch.color !== undefined ? { color: patch.color } : {}),
    ...(patch.folded !== undefined ? { folded: patch.folded } : {}),
    ...(patch.subCanvasId !== undefined ? { sub_canvas_id: patch.subCanvasId } : {}),
  };
  if (Object.keys(changed).length === 0) return;
  const update = { ...changed, updated_at: sql<Date>`now()` };
  if (patch.x === undefined || patch.y === undefined) {
    await db.updateTable("node_positions").set(update).where("node_id", "=", nodeId).where("surface", "=", surface).execute();
    return;
  }
  await db.insertInto("node_positions")
    .values({
      node_id: nodeId, surface, x: patch.x, y: patch.y, width: patch.width ?? null, height: patch.height ?? null,
      color: patch.color ?? null, folded: patch.folded ?? false, sub_canvas_id: patch.subCanvasId ?? null,
      workspace_id: workspaceId, updated_at: sql<Date>`now()`,
    })
    .onConflict((oc) => oc.columns(["node_id", "surface"]).doUpdateSet(update))
    .execute();
}

/** A surface's placements the actor may read (the global graph on bootstrap,
 *  a board's cards through readCards). */
export async function readPositionsForSurface(actor: ActorCtx | null, workspaceId: string, surface: string): Promise<SurfacePosition[]> {
  const params: unknown[] = [];
  const rows = await db.selectFrom("node_positions as np").innerJoin("content_nodes as n", "n.id", "np.node_id")
    .select(POSITION_COLUMNS)
    .where("np.workspace_id", "=", workspaceId).where("np.surface", "=", surface)
    .where(numberedSql<boolean>(readableScopeSql(actor, "n", params), params))
    .execute();
  return rows.map((row) => ({
    nodeId: row.node_id, x: row.x, y: row.y, width: row.width, height: row.height,
    color: row.color, folded: row.folded, subCanvasId: row.sub_canvas_id,
  }));
}

/** Drop all placements on a surface (e.g. when a canvas is deleted). Uses db
 *  (which runs on q()), so it joins an open transaction (the canvas-delete mutate) when present. */
export async function clearSurface(workspaceId: string, surface: string): Promise<void> {
  requireTransaction("clearSurface");
  await db.deleteFrom("node_positions").where("workspace_id", "=", workspaceId).where("surface", "=", surface).execute();
}

export type BoardCard = {
  nodeId: string;
  x: number;
  y: number;
  width?: number | null;
  height?: number | null;
  color?: string | null;
  folded?: boolean;
  subCanvasId?: string | null;
};

export type BoardSection = {
  id: string;
  title?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string | null;
  [extra: string]: unknown;
};

/** The whiteboard is a view of a note (migration 138): any live note can hold
 *  a board, keyed by its own id; a tag's board is keyed by the tag. 'canvas'
 *  is the retired node kind, still read from a database not yet migrated. */
export type BoardNode = { id: string; node_type: "content" | "canvas" | "class_tag" };

/** A tag's board is a shared arrangement of its members; every other board
 *  belongs to a note and is written as an edit of that note. */
export const isNoteBoard = (board: Pick<BoardNode, "node_type">) => !isTag(board);

export async function findBoardNode(workspaceId: string, id: string): Promise<BoardNode | null> {
  const r = await pool.query<BoardNode>(
    `SELECT id, node_type FROM content_nodes
      WHERE id = $1 AND workspace_id = $2 AND ${liveNodeSql()}
        AND node_type IN ('content', 'canvas', 'class_tag')`,
    [id, workspaceId],
  );
  return r.rows[0] ?? null;
}

/** `alias` is a note that has a whiteboard tab (a saved view of layout
 *  "canvas", shown or hidden) or is still the retired 'canvas' kind: the notes
 *  the /api/canvases list and its single-board routes speak of. The board's
 *  cards are node_positions with this note as surface, whether or not the tab
 *  record exists. */
export const whiteboardNoteSql = (alias: string) => `(
  ${alias}.node_type = 'canvas'
  OR (${alias}.node_type = 'content' AND EXISTS (
        SELECT 1 FROM function_refs wr
         WHERE wr.holder_node_id = ${alias}.id AND wr.instance <> '' AND wr.function_id = '${WHITEBOARD_LAYOUT}')))`;

/** The note still shows its 白板 (the same rule as the page's tabs,
 *  frontend lib/viewTabs buildViewTabs): its whiteboard record is not marked
 *  hidden. Removing the tab only sets `layout_config.hidden` on the record
 *  (a note with cards and no record shows the tab too), so the placements stay
 *  and showing the tab again brings them back. A hidden board lists none of
 *  its notes under "Appears on canvases" (services/canvasMemberships). */
export const whiteboardShownSql = (alias: string) => `NOT COALESCE((
  SELECT wr.config->'layout_config'->>'hidden' = 'true'
    FROM function_refs wr
   WHERE wr.holder_node_id = ${alias}.id AND wr.instance <> '' AND wr.function_id = '${WHITEBOARD_LAYOUT}'
   ORDER BY wr.created_at, wr.id LIMIT 1), false)`;

/** Whether a note's saved views (as the wire row carries them) include its whiteboard tab. */
export const hasWhiteboardTab = (views: unknown): boolean =>
  Array.isArray(views) && views.some((v) => !!v && typeof v === "object" && (v as { layout?: unknown }).layout === "canvas");

/** Give note `nodeId` a whiteboard tab, stored as a saved view of layout
 *  "canvas" (services/noteViews.ts). `opens_first` makes it the tab the note
 *  opens on until the person chooses another. For a note being created (or
 *  restored) in the caller's transaction: the tab is part of the creation, so
 *  it is not an event of its own. Uses db (on q()) to join that transaction. */
export async function addWhiteboardTab(
  nodeId: string,
  { name = "Canvas", opensFirst = true, layoutConfig }: { name?: string; opensFirst?: boolean; layoutConfig?: Record<string, unknown> } = {},
): Promise<void> {
  await addNoteLayoutTab(nodeId, WHITEBOARD_LAYOUT, { name, layoutConfig: layoutConfig ?? (opensFirst ? { opens_first: true } : {}) });
}

/** Give note `nodeId` a tab of a layout a module draws from the note itself (the handwriting module's 「手寫」), stored
 *  as a saved view like the whiteboard's. Like addWhiteboardTab, for a note being created or restored in the caller's
 *  transaction. The tab holds no data: the strokes are the note's own attribute and come back with its attributes. */
export async function addNoteLayoutTab(nodeId: string, layout: string, { name, layoutConfig, pinOrder = 0 }: { name: string; layoutConfig?: Record<string, unknown>; pinOrder?: number }): Promise<void> {
  requireTransaction("addNoteLayoutTab");
  const at = new Date().toISOString();
  const owner = await db.selectFrom("content_nodes").select("workspace_id").where("id", "=", nodeId).executeTakeFirst();
  if (!owner) return;
  await insertView({
    workspaceId: owner.workspace_id, holderId: nodeId, viewId: randomUUID(), layout,
    element: { name, filters: [], sorts: [], group_by: null, visible_fields: [], layout_config: layoutConfig ?? {}, pin_order: pinOrder, created_at: at, updated_at: at },
  });
}

export async function readSections(boardId: string): Promise<BoardSection[]> {
  const row = await db.selectFrom("node_attributes").select("value").where("node_id", "=", boardId).where("key", "=", "_canvas_sections").executeTakeFirst();
  if (!row) return [];
  try {
    const parsed: unknown = JSON.parse(row.value);
    return Array.isArray(parsed) ? (parsed as BoardSection[]) : [];
  } catch {
    return [];
  }
}

export async function readCards(actor: ActorCtx, workspaceId: string, boardId: string): Promise<BoardCard[]> {
  const params: unknown[] = [];
  const rows = await db.selectFrom("node_positions as np")
    .innerJoin("content_nodes as n", (join) => join.onRef("n.id", "=", "np.node_id").on(sql<boolean>`${sql.raw(liveNodeSql("n"))}`))
    .select(POSITION_COLUMNS)
    .where("np.workspace_id", "=", workspaceId).where("np.surface", "=", boardId)
    .where(numberedSql<boolean>(readableScopeSql(actor, "n", params), params))
    .execute();
  // Same wire shape GET /api/canvases/:id has always returned: optional
  // fields are omitted when unset.
  return rows.map((p) => ({
    nodeId: p.node_id, x: p.x, y: p.y,
    ...(p.width != null ? { width: p.width } : {}),
    ...(p.height != null ? { height: p.height } : {}),
    ...(p.color != null ? { color: p.color } : {}),
    ...(p.folded ? { folded: p.folded } : {}),
    ...(p.sub_canvas_id != null ? { subCanvasId: p.sub_canvas_id } : {}),
  }));
}

/** The subset of `ids` whose cards the actor may place or remove: live notes
 *  they can read, and trashed notes of a space they can read. A card of a
 *  trashed note is kept, not shown (listing joins live notes), so a removal
 *  or placement made meanwhile is still there once the note is restored. */
export async function boardCardNotesAmong(actor: ActorCtx, workspaceId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const params: unknown[] = [];
  const live = readableScopeSql(actor, "n", params);
  const trashed = spaceScopeSql(actor, "n", params);
  const rows = await db.selectFrom("content_nodes as n").select("n.id")
    .where("n.workspace_id", "=", workspaceId).where(sql<boolean>`n.id = ANY(${ids}::uuid[])`)
    .where(numberedSql<boolean>(`((${liveNodeSql("n")} AND ${live}) OR (n.deleted_at IS NOT NULL AND ${trashed}))`, params))
    .execute();
  return new Set(rows.map((row) => row.id));
}

/** Of `nodeIds`, the notes not on board `boardId` yet, each with the space it is in (and that space's kind), and
 *  the board's own space: what `boardCardSpaceRefused` (@onden/markdown/contract) judges a new card by. */
export async function newCardSpaces(workspaceId: string, boardId: string, nodeIds: string[]): Promise<{
  boardSpaceId: string | null;
  notes: Array<{ id: string; spaceId: string | null; spaceKind: string | null }>;
}> {
  const board = await db.selectFrom("content_nodes").select("space_id")
    .where("id", "=", boardId).where("workspace_id", "=", workspaceId).executeTakeFirst();
  if (nodeIds.length === 0) return { boardSpaceId: board?.space_id ?? null, notes: [] };
  const rows = await db.selectFrom("content_nodes as n")
    .leftJoin("spaces as s", "s.id", "n.space_id")
    .select(["n.id", "n.space_id", "s.kind"])
    .where("n.workspace_id", "=", workspaceId).where("n.id", "in", nodeIds)
    .where(({ not, exists, selectFrom }) => not(exists(selectFrom("node_positions as np").select("np.node_id")
      .whereRef("np.node_id", "=", "n.id").where("np.workspace_id", "=", workspaceId).where("np.surface", "=", boardId))))
    .execute();
  return {
    boardSpaceId: board?.space_id ?? null,
    notes: rows.map((row) => ({ id: row.id, spaceId: row.space_id, spaceKind: row.kind ?? null })),
  };
}

/** Store a board's section frames (an empty list removes the attribute). */
export async function writeSections(workspaceId: string, boardId: string, sections: readonly unknown[]): Promise<void> {
  requireTransaction("writeSections");
  if (sections.length === 0) {
    await db.deleteFrom("node_attributes").where("node_id", "=", boardId).where("key", "=", "_canvas_sections").execute();
    return;
  }
  await db.insertInto("node_attributes")
    .values({ workspace_id: workspaceId, node_id: boardId, key: "_canvas_sections", value: JSON.stringify(sections), value_type: "text", source: "ui" })
    .onConflict((oc) => oc.columns(["node_id", "key"]).doUpdateSet((eb) => ({ value: eb.ref("excluded.value"), updated_at: sql<Date>`now()` })))
    .execute();
}
