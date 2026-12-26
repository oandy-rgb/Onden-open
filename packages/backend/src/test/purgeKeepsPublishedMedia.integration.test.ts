// A permanent delete keeps a file another note's published page still shows (attachment-replication proposal §6.1 source 4; batch 1).
// Before batch 1 the purge asked only notes, fields, rescues and saved versions: a picture that the deleted note and another published
// note both showed, but whose other note's text had changed since the publish, was deleted, and the live site showed a broken image.
// The deleted note's own page does not keep it (its copy leaves the snapshot in the same delete).
// SAFETY: only runs against a *_test database; skips otherwise.
import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { getWorkspaceId, q } from "../db.js";
import { mediaStillReferenced } from "../services/purgedContent.js";
import { recordSnapshotMedia } from "../services/snapshotMedia.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { seedQ } from "./helpers/seedQ.js";

describe.skipIf(!isTestDatabase())("a permanent delete and the published site", () => {
  it("keeps a file another published page shows, and not one only the deleted note's page shows", async () => {
    const ws = await getWorkspaceId();
    const space = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND deleted_at IS NULL ORDER BY created_at LIMIT 1`, [ws])).rows[0]!.id;
    const file = `${randomBytes(16).toString("hex")}.webp`;
    const note = async (title: string, markdown: string) => (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id) VALUES ($1, 'manual', 'content', $2, $2, $3, $4) RETURNING id::text`,
      [ws, `${title} ${randomBytes(4).toString("hex")}`, markdown, space])).rows[0]!.id;
    const leaving = await note("leaving", `![](/api/media/${file})`);
    // published with the picture; its text no longer names it, but the site still shows the page as it was published
    const other = await note("other", "rewritten since the publish");
    const snapshot = (await q<{ id: string }>(
      `INSERT INTO publish_snapshots (workspace_id, title, event_cursor, payload) VALUES ($1, 'site', 0, '{}'::jsonb) RETURNING id::text`, [ws])).rows[0]!.id;
    try {
      await recordSnapshotMedia(snapshot, { nodes: [{ id: leaving, markdown: `![](/api/media/${file})` }] });
      expect([...await mediaStillReferenced(ws, [file], [leaving], [])]).toEqual([]);
      await recordSnapshotMedia(snapshot, { nodes: [{ id: leaving, markdown: `![](/api/media/${file})` }, { id: other, markdown: `![](/api/media/${file})` }] });
      expect([...await mediaStillReferenced(ws, [file], [leaving], [])]).toEqual([file]);
    } finally {
      await q(`DELETE FROM publish_snapshots WHERE id = $1`, [snapshot]);
    }
  });
});
