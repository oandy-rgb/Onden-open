// The RSS reading list (GET /api/rss/items, no bodies; the reader fetches one
// article at a time). Continuation-paged: ordered by COALESCE(published_at,
// fetched_at) DESC, cursor = "<ts>~<id>" of the last row. IRON LAW: scoped to
// readable source ids in SQL.

import { personalDataOwnerId } from "../../spine/authority.js";
import { isUuid } from "@onden/markdown";
import { sql } from "kysely";
import { db, numberedSql } from "../../dbKysely.js";
import type { ActorCtx } from "../../types.js";
import { notMutedSql } from "./mutes.js";
import { hideUnreadableSaves, stagingCols, toStagingRow, type StagingRow } from "./items.js";
import type { SourceVoice } from "./sources.js";
import { readableSourceIds } from "./subscriptions.js";

export type ItemListRequest = { sourceId?: string; /** Only the feeds of this voice (「聲音」: the people). */ voice?: SourceVoice; limit: number; cursor?: string };
export type ItemList = { rows: StagingRow[]; nextCursor: string | null } | { badCursor: true };

export async function listStagedItems(actor: ActorCtx | null, workspaceId: string, req: ItemListRequest): Promise<ItemList> {
  let sourceIds = await readableSourceIds(actor, workspaceId, req.voice);
  if (req.sourceId) sourceIds = sourceIds.filter((id) => id === req.sourceId);
  if (sourceIds.length === 0) return { rows: [], nextCursor: null };

  let cursor: { ts: string; id: string } | null = null;
  if (req.cursor) {
    const sep = req.cursor.lastIndexOf("~");
    const ts = sep > 0 ? req.cursor.slice(0, sep) : "";
    const id = sep > 0 ? req.cursor.slice(sep + 1) : "";
    if (Number.isNaN(Date.parse(ts)) || !isUuid(id)) return { badCursor: true };
    cursor = { ts, id };
  }

  let query = db.selectFrom("rss_staging").select(stagingCols(actor ? personalDataOwnerId(actor) : ""))
    .where("workspace_id", "=", workspaceId).where(sql<boolean>`subscription_id = ANY(${sourceIds}::uuid[])`)
    .where("tombstoned_at", "is", null).where(numberedSql<boolean>(notMutedSql("$1"), [actor ? personalDataOwnerId(actor) : ""]));
  if (cursor) query = query.where(sql<boolean>`(COALESCE(published_at, fetched_at), id) < (${cursor.ts}::timestamptz, ${cursor.id}::uuid)`);
  const fetched = (await query
    .orderBy(sql`COALESCE(published_at, fetched_at)`, "desc").orderBy("id", "desc")
    .limit(req.limit + 1).execute()).map(toStagingRow);
  const rows = actor ? await hideUnreadableSaves(actor, workspaceId, fetched.slice(0, req.limit)) : fetched.slice(0, req.limit);
  const last = rows[rows.length - 1];
  const nextCursor = fetched.length > req.limit && last
    ? `${new Date(last.published_at ?? last.fetched_at).toISOString()}~${last.id}`
    : null;
  return { rows, nextCursor };
}
