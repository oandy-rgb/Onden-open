// Taken-down notes stay off the site until the next publish (owner
// 2026-11-14). The served site is the latest snapshot minus what the live
// workspace no longer allows; without a record, a note that left (「不發布」,
// trashed, its space switched off) and then qualified again would be served
// again from the OLD snapshot's text, unseen by the owner. So every change that
// may remove something (the website module's hooks, which already call
// requestSiteRebuild inside the writing transaction) first records the
// snapshot's notes that the published set no longer holds, as `taken_down` in
// that snapshot's payload. The record lives and dies with the snapshot: the
// next publish stores a new snapshot built from the notes allowed then, so
// every returning note is in it and nothing needs clearing. No new table.

import { sql } from "kysely";
import { CodedStatusError } from "../../../statusError.js";
import { mutate } from "../../../spine/mutate.js";
import { enqueueSiteOutput } from "../../../services/outbox.js";
import { recordSnapshotMedia } from "../../../services/snapshotMedia.js";
import type { ActorCtx } from "../../../types.js";
import { db } from "../../../dbKysely.js";
import { anyHidden, pictureSourceIds, publishedNodeIds } from "./publishedSet.js";
import { latestSnapshotPayload, latestSnapshotRow } from "./latestSnapshot.js";
import { keepShownTags } from "./redaction.js";
import { withCurrentIds, withFormerIds } from "../../../services/idRewrites.js";

/** What the latest snapshot carries that the published set no longer holds and
 *  that is not recorded yet; null when the workspace never published. Reads only. */
async function newlyTakenDown(workspaceId: string): Promise<{ id: string; gone: string[]; pictures: string[] } | null> {
  // A workspace never published has no record to add to, and working out the published set reads every note of it: a backup restore did that once a
  // note (versionCommitCost.integration.test.ts).
  if (!(await sql`SELECT 1 FROM ${latestSnapshotRow(workspaceId)} p`.execute(db)).rows[0]) return null;
  // (a snapshot made before migration 201 names a note whose id it changed by the old one: that note is still allowed, not gone)
  const allowed = [...(await withFormerIds(workspaceId, await publishedNodeIds(workspaceId)))];
  const latest = (await sql<{ id: string; gone: string[] }>`
    SELECT p.id, ARRAY(
              SELECT n->>'id' FROM jsonb_array_elements(coalesce(p.payload->'nodes', '[]'::jsonb)) n
               WHERE NOT (n->>'id' = ANY(${allowed}::text[]))
                 AND NOT (coalesce(p.payload->'taken_down', '[]'::jsonb) @> to_jsonb(n->>'id'))) AS gone
       FROM ${latestSnapshotRow(workspaceId)} p`.execute(db)).rows[0];
  if (!latest) return null;
  // The same for the pictures of embedded drawings, in its own list (picturesTakenDownSince).
  return { ...latest, pictures: await picturesTakenDownSince(latest.id, workspaceId) };
}

/** Add to the latest snapshot's `taken_down` every note it carries that the
 *  published set no longer holds. Call in the transaction of the change. */
export async function recordTakedowns(workspaceId: string): Promise<void> {
  const latest = await newlyTakenDown(workspaceId);
  if (!latest) return;
  if (latest.gone.length > 0) {
    await sql`UPDATE publish_snapshots
                 SET payload = jsonb_set(payload, '{taken_down}', coalesce(payload->'taken_down', '[]'::jsonb) || to_jsonb(${latest.gone}::text[]))
               WHERE id = ${latest.id}`.execute(db);
  }
  if (latest.pictures.length > 0) {
    const entries = JSON.stringify(latest.pictures.map((id) => ({ source_node_id: id })));
    await sql`UPDATE publish_snapshots
                 SET payload = jsonb_set(payload, '{pictures_taken_down}', coalesce(payload->'pictures_taken_down', '[]'::jsonb) || ${entries}::jsonb)
               WHERE id = ${latest.id}`.execute(db);
  }
}

/** Whether the change just written takes a page or a picture off the site that
 *  the record does not hold yet. */
export async function takesPagesDown(workspaceId: string): Promise<boolean> {
  const latest = await newlyTakenDown(workspaceId);
  return !!latest && (latest.gone.length > 0 || latest.pictures.length > 0);
}

/** Whether something of `nodeIds` may no longer be shown: one of them is hidden,
 *  or the latest snapshot shows on one a tag the site may no longer show there
 *  (removed, hidden, trashed: keepShownTags's own rule). */
export async function takesVisibilityDown(workspaceId: string, nodeIds: string[]): Promise<boolean> {
  if (await anyHidden(workspaceId, nodeIds)) return true;
  const ids = [...await withFormerIds(workspaceId, new Set(nodeIds))];
  const frozen = (await sql<{ id: string; tags: unknown }>`
    SELECT n->>'id' AS id, n->'tags' AS tags
      FROM jsonb_array_elements(coalesce(${latestSnapshotPayload(workspaceId)}->'nodes', '[]'::jsonb)) n
     WHERE n->>'id' = ANY(${ids}::text[])`.execute(db)).rows;
  const shown = frozen.map((n) => ({ ...n }));
  await keepShownTags(shown);
  return frozen.some((n, i) => Array.isArray(n.tags) && (shown[i]!.tags as unknown[]).length < n.tags.length);
}

/** The drawings whose pictures the snapshot `snapshotId` carries (its small
 *  `picture_sources` list, drawingEmbeds.pictureSourceList — not a scan of
 *  every note), and those of them already recorded as taken down. */
async function snapshotPictureSources(snapshotId: string): Promise<{ sources: string[]; gone: Set<string> }> {
  const row = (await sql<{ sources: string[]; gone: string[] }>`
    SELECT ARRAY(SELECT s->>'source_node_id' FROM jsonb_array_elements(coalesce(p.payload->'picture_sources', '[]'::jsonb)) s) AS sources,
           ARRAY(SELECT t->>'source_node_id' FROM jsonb_array_elements(coalesce(p.payload->'pictures_taken_down', '[]'::jsonb)) t) AS gone
      FROM publish_snapshots p WHERE p.id = ${snapshotId}`.execute(db)).rows[0];
  return { sources: row?.sources ?? [], gone: new Set(row?.gone ?? []) };
}

/** The same rule for the pictures of embedded drawings: a drawing whose
 *  picture the snapshot carries and that may no longer lend it
 *  (publishedSet.pictureSourceIds: marked 「不發布」, trashed, moved to someone
 *  else's personal space) is recorded in `pictures_taken_down`, so putting it
 *  back does not serve the old picture before the next publish. Its own list,
 *  not `taken_down`: a drawing can leave the site as a page and still lend its
 *  picture. Each entry names the drawing as `source_node_id`, so a permanent
 *  delete takes the entry with it (purgedContent.withoutNodes). Reads only:
 *  returns the drawings to add; recordTakedowns writes them. */
async function picturesTakenDownSince(snapshotId: string, workspaceId: string): Promise<string[]> {
  const { sources, gone } = await snapshotPictureSources(snapshotId);
  if (sources.length === 0) return [];
  const allowed = await pictureSourceIds(workspaceId, sources);
  return sources.filter((id) => !allowed.has(id) && !gone.has(id));
}

/** The drawings among `sources` whose pictures the served site shows now:
 *  those that may lend it (publishedSet.pictureSourceIds) and were not taken
 *  down since the snapshot (`takenDown`: its `pictures_taken_down`). */
export async function servedPictureSources(workspaceId: string, sources: readonly string[], takenDown: unknown): Promise<Set<string>> {
  const gone = new Set((Array.isArray(takenDown) ? takenDown : [])
    .map((entry) => (entry as { source_node_id?: unknown } | null)?.source_node_id)
    .filter((id): id is string => typeof id === "string"));
  return pictureSourceIds(workspaceId, sources.filter((id) => !gone.has(id)));
}

/** The notes the latest snapshot carries that were taken down since it was
 *  stored: they wait for the next publish even if they qualify again. */
export async function takenDownSinceLastPublish(workspaceId: string): Promise<Set<string>> {
  const r = await sql<{ id: string }>`
    SELECT jsonb_array_elements_text(coalesce(payload->'taken_down', '[]'::jsonb)) AS id
      FROM (SELECT ${latestSnapshotPayload(workspaceId)} AS payload) l`.execute(db);
  // (a record made before migration 201 names a note by its old id: it is taken down under the new one too)
  return withCurrentIds(workspaceId, new Set(r.rows.map((row) => row.id)));
}

/** Take the whole site down (asked when the website is turned off) and push the
 *  empty copy. Every note of the latest snapshot is recorded as taken down, and
 *  `site_down` covers what is not a note (title, design, logo): every reader
 *  surface then reads as never published (servedSite.loadServedSite). Nothing is
 *  deleted, and the next publish stores a snapshot without either. A site never
 *  published has nothing to take down.
 *  `edition` names the site: any edition of it (the one /site/up answered). One
 *  this workspace does not have is refused and nothing changes. */
export async function takeSiteDown(actor: ActorCtx, workspaceId: string, edition: string): Promise<void> {
  await mutate({
    actor, workspaceId, authority: { kind: "principal_admin" },
    event: { type: "SITE_TAKEN_DOWN", targetType: "workspace", targetId: workspaceId, external: true },
    apply: async ({ eventId }) => {
      const named = await db.selectFrom("publish_snapshots").select("id").where("workspace_id", "=", workspaceId).where("id", "=", edition).executeTakeFirst();
      if (!named) throw new CodedStatusError(404, "snapshot_missing", "This edition is no longer available.");
      const row = (await sql<{ id: string; payload: Record<string, unknown> }>`
        UPDATE publish_snapshots
           SET payload = payload || jsonb_build_object('site_down', true, 'settings_frozen', true, 'taken_down',
                 (SELECT coalesce(jsonb_agg(n->>'id'), '[]'::jsonb) FROM jsonb_array_elements(coalesce(payload->'nodes', '[]'::jsonb)) n))
         WHERE id = (SELECT id FROM ${latestSnapshotRow(workspaceId)} l)
         RETURNING id::text, payload`.execute(db)).rows[0];
      if (!row) return;
      await recordSnapshotMedia(row.id, row.payload);
      await enqueueSiteOutput({ workspaceId, snapshotId: row.id, triggeredByEventId: eventId });
    },
  });
}

/** Where the site stands as a whole: never published, up, or taken down (takeSiteDown). */
export async function siteState(workspaceId: string): Promise<"none" | "up" | "down"> {
  const r = await sql<{ down: boolean }>`
    SELECT payload->'site_down' IS NOT NULL AS down FROM ${latestSnapshotRow(workspaceId)} l`.execute(db);
  return !r.rows[0] ? "none" : r.rows[0].down ? "down" : "up";
}

/** The edition the public site shows now; null when never published or taken down. */
export async function publicEdition(workspaceId: string): Promise<string | null> {
  const r = await sql<{ id: string }>`
    SELECT id::text FROM publish_snapshots
     WHERE id = (SELECT id FROM ${latestSnapshotRow(workspaceId)} l) AND payload->'site_down' IS NULL`.execute(db);
  return r.rows[0]?.id ?? null;
}

/** The notes the served site may show now: the published set minus those
 *  taken down since the last publish. What every reader-facing surface (the
 *  served snapshot, the media gate) filters the snapshot by; a NEW snapshot
 *  (the publish, its preview) is built from publishedNodeIds, so returning
 *  notes come back with it. */
export async function servedNodeIds(workspaceId: string): Promise<Set<string>> {
  const [allowed, taken] = await Promise.all([publishedNodeIds(workspaceId), takenDownSinceLastPublish(workspaceId)]);
  for (const id of taken) allowed.delete(id);
  return allowed;
}

/** Did an edit just empty a note the latest snapshot still carries? Its text is the
 *  only thing the live site read it by (publishedSet's blank rule), so the live site
 *  drops it at once while a static copy keeps the old page until it is pushed again.
 *  Only a blank body is looked up in the snapshot, so an ordinary edit costs nothing.
 *  A note already recorded as taken down asks for nothing. */
export async function emptiedOnSite(workspaceId: string, nodeId: string, markdown: string): Promise<boolean> {
  if (/\S/.test(markdown)) return false;
  // (a snapshot made before migration 201 names a note by the id it had then)
  const ids = [...await withFormerIds(workspaceId, new Set([nodeId]))];
  const carried = (await sql<{ carried: boolean }>`
    SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(${latestSnapshotPayload(workspaceId)}->'nodes', '[]'::jsonb)) n
                    WHERE n->>'id' = ANY(${ids}::text[])
                      AND NOT (coalesce(${latestSnapshotPayload(workspaceId)}->'taken_down', '[]'::jsonb) ?| ${ids}::text[])) AS carried`.execute(db)).rows[0]?.carried;
  return carried === true;
}
