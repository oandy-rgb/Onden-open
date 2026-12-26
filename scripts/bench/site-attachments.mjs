// In-memory fixture for site-zip. The real anonymous media gate consults
// upload owners, the snapshot index and the publishing space before copying.
import assert from "node:assert/strict";
import { createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { buffer, text } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { noiseRecording } from "../../packages/frontend/e2e/fullstack/siteRecording.mts";

export function attachments(nodes, count) {
  assert(Number.isInteger(count) && count >= 0 && count <= nodes.length, "use 0 to one attachment per article");
  const names = nodes.slice(0, count).map(n => n.id.replaceAll("-", "") + ".wav");
  const pages = new Map();
  nodes.forEach((node, i) => {
    const name = count ? names[i % count] : null;
    if (name) node.markdown += `\n\n![錄音](/api/media/${name})`;
    pages.set(node.slug, name);
  });

  async function seed(root) {
    // Set the driver before importing any server module. Never inherit a
    // workspace database directory, snapshot or media store.
    process.env.ONDEN_DB_DRIVER = "pglite";
    process.env.ONDEN_PGLITE_DIR = "memory://";
    delete process.env.ONDEN_PGLITE_SNAPSHOT;
    const { dbDriver, migrate, getWorkspaceId, withTransaction, q } = await import("../../packages/backend/dist/db.js");
    assert.equal(dbDriver, "pglite");
    const { diskMediaFiles, useMediaFiles } = await import("../../packages/backend/dist/services/mediaFiles.js");
    const { recordSnapshotMedia } = await import("../../packages/backend/dist/services/snapshotMedia.js");
    const store = diskMediaFiles(join(root, "uploads"));
    useMediaFiles(store);
    await migrate();
    const ws = await getWorkspaceId();
    await withTransaction(async () => {
      const space = (await q(`UPDATE spaces SET capabilities = '{"publish":true}'
        WHERE workspace_id = $1 AND is_default RETURNING id`, [ws])).rows[0].id;
      await q(`INSERT INTO content_nodes (workspace_id, space_id, source_type, node_type, id, title, slug, markdown)
        SELECT $1, $2, 'manual', 'content', id, title, slug, markdown
        FROM jsonb_to_recordset($3) AS n(id uuid, title text, slug text, markdown text)`, [ws, space, JSON.stringify(nodes)]);
      await q(`INSERT INTO media_files (workspace_id, uploader_actor_id, filename, extension, origin)
        SELECT $1, 'fixture', name, substring(name from '\\.[A-Za-z0-9]+$'), 'upload' FROM unnest($2::text[]) AS m(name)`, [ws, names]);
      await q(`INSERT INTO media_claims (workspace_id, filename, node_id)
        SELECT $1, name, owner_id FROM unnest($2::text[], $3::uuid[]) AS m(name, owner_id)`,
      [ws, names, nodes.slice(0, count).map(n => n.id)]);
      const snapshot = await q(`INSERT INTO publish_snapshots (workspace_id, title, event_cursor, payload, artifact_ref)
        VALUES ($1, '筆記', 0, $2, '/site/') RETURNING id`, [ws, JSON.stringify({ nodes, edges: [] })]);
      await recordSnapshotMedia(snapshot.rows[0].id, { nodes });
    });
    for (const [i, name] of names.entries()) await store.write(name, noiseRecording(i));
    return ws;
  }

  async function verify(root, archive, previous) {
    const { openZip } = await import("../../packages/backend/dist/services/zip.js");
    const path = join(root, "download.zip");
    await pipeline(archive, createWriteStream(path));
    const zip = await openZip(path);
    try {
      const entries = new Map(zip.entries.map(e => [e.name, e]));
      assert.equal(entries.size, zip.entries.length, "duplicate ZIP entry");
      const history = zip.entries.filter(e => e.name.startsWith("site/history/") && e.name.endsWith(".html"));
      assert.equal(history.length, previous.length * nodes.length);
      for (const [slug, name] of pages) {
        for (const edition of [null, ...previous]) {
          const page = edition ? `site/history/${edition.id}/${slug}/index.html` : `site/${slug}/index.html`;
          assert(entries.has(page), page);
          const html = await text(await zip.openEntry(entries.get(page)));
          assert(!html.includes("/api/media/"), page);
          const prefix = edition ? "../../../../" : "../../";
          if (name) assert(html.includes(`src="${prefix}media/${name}"`), page);
          else assert(!html.includes("<audio"), page);
          if (edition) assert(html.includes(`datetime="${edition.at}"`), page);
          else for (const { id } of previous) assert(html.includes(`href="../history/${id}/${slug}/index.html"`), page);
        }
      }
      const media = zip.entries.filter(e => e.name.startsWith("media/"));
      assert.equal(media.length, count);
      for (const [i, name] of names.entries()) {
        const data = await buffer(await zip.openEntry(entries.get("media/" + name)));
        assert(data.equals(noiseRecording(i)), name);
      }
      console.log(JSON.stringify({ articles: pages.size, attachments: media.length,
        historyPages: history.length,
        historyBytes: history.reduce((sum, e) => sum + e.uncompressedSize, 0),
        historyCompressed: history.reduce((sum, e) => sum + e.compressedSize, 0),
        mediaBytes: media.reduce((sum, e) => sum + e.uncompressedSize, 0),
        mediaCompressed: media.reduce((sum, e) => sum + e.compressedSize, 0) }));
      return (await stat(path)).size;
    } finally {
      zip.close();
    }
  }
  return { seed, verify };
}
