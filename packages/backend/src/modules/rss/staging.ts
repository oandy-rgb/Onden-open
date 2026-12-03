// Writes to the RSS staging buffer (rss_staging, rss_seen): who has seen an
// item, the note an item was saved as, and a full-text body loaded in place.
// Buffer state — no domain event. Moved from routes.ts (depth audit D2); the
// routes gate each item for the caller before calling.

import { sql } from "kysely";
import { db } from "../../dbKysely.js";

/** Mark staging rows seen (or unseen again) for one person. Items whose
 *  source sits in a space with the shared-"seen" switch on (a lab's common
 *  reading list) are marked for everyone instead: the stream's own seen_at,
 *  with any personal marks on them cleared. A personal mark names its article
 *  by (feed, guid) (migration 253), so it travels to the person's other nodes
 *  whatever id the article has there; the shared seen_at does not travel yet.
 *
 *  A mark whose article this node does not hold (it came from another of the
 *  person's nodes for an article this node never fetched) is kept as it is: it
 *  shows nothing here, and nothing deletes it (no delete that would travel).
 *  Taking such marks back is the permanent-delete redesign's local cleanup
 *  (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.8). */
export async function markSeen(stagingIds: string[], actorId: string, seen: boolean): Promise<void> {
  if (stagingIds.length === 0) return;
  const shared = (await db.selectFrom("rss_staging as st")
    .innerJoin("rss_subscriptions as src", "src.id", "st.subscription_id")
    .innerJoin("spaces as sp", (join) => join.onRef("sp.id", "=", "src.space_id").on(sql<boolean>`(sp.capabilities->>'shared_seen') = 'true'`))
    .select("st.id").where(sql<boolean>`st.id = ANY(${stagingIds}::uuid[])`).execute()).map((r) => r.id);
  if (shared.length) {
    await db.updateTable("rss_staging").set({ seen_at: seen ? sql`COALESCE(seen_at, now())` : null })
      .where(sql<boolean>`id = ANY(${shared}::uuid[])`).execute();
    await db.deleteFrom("rss_seen")
      .where(sql<boolean>`(subscription_id, guid) IN (SELECT st.subscription_id, st.guid FROM rss_staging st WHERE st.id = ANY(${shared}::uuid[]))`).execute();
    stagingIds = stagingIds.filter((id) => !shared.includes(id));
    if (stagingIds.length === 0) return;
  }
  await db.insertInto("rss_seen").columns(["subscription_id", "guid", "workspace_id", "actor_id", "seen"])
    .expression(sql<{ subscription_id: string; guid: string; workspace_id: string; actor_id: string; seen: boolean }>`
      SELECT st.subscription_id, st.guid, st.workspace_id, ${actorId}, ${seen} FROM rss_staging st WHERE st.id = ANY(${stagingIds}::uuid[])`)
    .onConflict((conflict) => conflict.columns(["subscription_id", "actor_id", "guid"]).doUpdateSet((eb) => ({ seen: eb.ref("excluded.seen"), seen_at: sql`now()` })))
    .execute();
}

/** Point a staging row at the note it was saved as (the save's tombstone-
 *  with-a-pointer; it is never cleared). */
export async function linkSavedNote(stagingId: string, workspaceId: string, nodeId: string): Promise<void> {
  await db.updateTable("rss_staging").set({ saved_node_id: nodeId }).where("id", "=", stagingId).where("workspace_id", "=", workspaceId).execute();
}

/** Replace an unsaved item's body with the full article (載入全文). */
export async function replaceStagingBody(stagingId: string, workspaceId: string, body: string): Promise<void> {
  await db.updateTable("rss_staging").set({ body }).where("id", "=", stagingId).where("workspace_id", "=", workspaceId).execute();
}
