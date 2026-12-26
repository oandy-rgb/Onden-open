// Folder import must not lose a note or its bytes: a tag name no tag can have is kept in the note's text, and a
// file's byte order mark comes back on export. Runs against a *_test database only.
import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll, vi } from "vitest";
import { NODE_MARKDOWN_MAX } from "@onden/markdown";
import { q, getWorkspaceId } from "../db.js";
import { seedQ } from "./helpers/seedQ.js";

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /_test\b/.test(DB);

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));

const { app } = await import("../app.js");

async function send(source: { id: string; name: string }, files: Array<{ path: string; content: string }>, extra: Record<string, unknown> = {}) {
  const res = await app.request("/api/import/obsidian", { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" },
    body: JSON.stringify({ source, upsert: true, files, ...extra }) });
  expect(res.status).toBe(200);
  return await res.json() as Record<string, unknown>;
}
const importFile = (path: string, content: string, source: { id: string; name: string }) => send(source, [{ path, content }]);
/** A file as the Markdown export writes a note with relation fields. */
const exported = (title: string, fields = "") => ({ path: `${title}.md`,
  content: `---\ntitle: ${title}\nid: ${randomUUID()}\nupdated_at: 2026-01-02 03:04:05+00\n${fields}---\nbody\n` });

describe.skipIf(!isTestDb)("folder import keeps every note and its bytes", () => {
  let ws = "";
  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
    ws = await getWorkspaceId();
  });
  const note = async (title: string) => (await q<{ id: string; markdown: string }>(
    `SELECT id::text, markdown FROM content_nodes WHERE workspace_id=$1 AND title=$2 AND deleted_at IS NULL`, [ws, title])).rows[0];
  const tags = async (id: string) => (await q<{ title: string }>(
    `SELECT t.title FROM node_tags nt JOIN content_nodes t ON t.id=nt.tag_id WHERE nt.node_id=$1 ORDER BY 1`, [id])).rows.map((r) => r.title);

  it("a tag name no tag can have does not drop the note: it is kept in the text and listed", async () => {
    const stamp = randomUUID().slice(0, 8), title = `bad-tag-${stamp}`, source = { id: randomUUID(), name: "bad-tag" };
    const content = `---\ntags: [good-${stamp}, "#hash-${stamp}", parent-${stamp}/a:b]\n---\nbody ^k1\n`;
    const result = await importFile(`${title}.md`, content, source);
    expect(result).toMatchObject({ imported: 1, skipped: 0, tags_skipped: [{ path: `${title}.md`, tags: [`#hash-${stamp}`, `parent-${stamp}/a:b`] }] });
    const stored = await note(title);
    expect(stored!.markdown).toBe(`---\nunimported_tags: ["#hash-${stamp}","parent-${stamp}/a:b"]\n---\nbody\n`);
    expect(await tags(stored!.id)).toEqual([`good-${stamp}`]);
    // The block id still marks its line, and the same file again changes nothing.
    expect((await q<{ n: string }>(`SELECT count(*)::text AS n FROM block_anchors WHERE note_id=$1`, [stored!.id])).rows[0]!.n).toBe("1");
    expect(await importFile(`${title}.md`, content, source)).toMatchObject({ unchanged: 1, imported: 0, updated: 0 });
  });

  it("a byte order mark stays out of the text and comes back on export", async () => {
    const title = `bom-${randomUUID().slice(0, 8)}`, source = { id: randomUUID(), name: "bom" };
    await importFile(`${title}.md`, `\uFEFF---\nstatus: reading\n---\n# Heading\n`, source);
    const stored = await note(title);
    expect(stored!.markdown).toBe("---\nstatus: reading\n---\n# Heading\n");
    const { exportedSingleNoteFile } = await import("../services/exportZip.js");
    const file = await exportedSingleNoteFile(null, ws, stored!.id, { title, markdown: stored!.markdown }, "text");
    expect(file!.startsWith("\uFEFF---\ntitle: ")).toBe(true);
    expect(file!.indexOf("\uFEFF", 1)).toBe(-1);
    // A later version of the file without the mark forgets it.
    await importFile(`${title}.md`, "---\nstatus: done\n---\n# Heading\n", source);
    const after = await note(title);
    expect((await exportedSingleNoteFile(null, ws, after!.id, { title, markdown: after!.markdown }, "text"))!.startsWith("---")).toBe(true);
  });

  const attribute = async (title: string, key: string) => (await q<{ value: string; value_type: string }>(
    `SELECT value, value_type FROM node_attributes WHERE node_id=$1 AND key=$2`, [(await note(title))!.id, key])).rows[0];

  it("relations sent in an earlier request than their notes are linked after the last one", async () => {
    const s = randomUUID().slice(0, 8), source = { id: randomUUID(), name: "rel" };
    const book = exported(`book-${s}`, `author: "[[author-${s}]]"\nalso: ["[[author-${s}]]"]\n`);
    const author = exported(`author-${s}`, `region: "[[region-${s}]]"\n`);
    const region = exported(`region-${s}`);
    const first = await send(source, [book], { relations_later: true });
    const second = await send(source, [author, region], { relations_later: true });
    expect([first.relations_pending, second.relations_pending]).toEqual([[book.path], [author.path]]);
    expect(await send(source, [book, author], { relations_only: true })).toMatchObject({ relations_resolved: 3, relations_unresolved: 0 });
    expect((await attribute(`book-${s}`, "author"))).toMatchObject({ value: (await note(`author-${s}`))!.id, value_type: "node_ref" });
    expect((await attribute(`author-${s}`, "region"))!.value_type).toBe("node_ref");
    // Again from the same source: linked relations are left alone.
    expect(await send(source, [book, author], { relations_later: true })).toMatchObject({ unchanged: 2, relations_pending: [] });
  });

  // Every way the linking step can meet a field: what the tag declares for it × when the linking runs × what the person
  // did to the field in between. "one request": the named note is missing at first and the same files come again with
  // it. "several requests": the named note is in a later request, and the last pass links.
  for (const declared of [true, false]) for (const several of [false, true]) {
    it(`a relation field (${declared ? "declared" : "not declared"} by a tag), ${several ? "several requests" : "one request"}: linked unless the person changed it`, async () => {
      const s = randomUUID().slice(0, 8), source = { id: randomUUID(), name: "rel-table" }, tag = `shelf-${s}`;
      if (declared) expect((await app.request("/api/tags/import", { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" },
        body: JSON.stringify({ name: tag, fields: [{ name: "author", type: "relation" }] }) })).status).toBeLessThan(300);
      const books = ["moved", "typed", "removed", "kept"].map((n) => exported(`${n}-${s}`, `tags: [${tag}]\nauthor: "[[author-${s}]]"\n`));
      const targets = [exported(`author-${s}`), exported(`other-${s}`)];
      await send(source, books, several ? { relations_later: true } : {});
      if (several) await send(source, targets, { relations_later: true });
      else await send(source, [targets[1]!]);
      const field = async (title: string, method: string, body?: unknown) => expect((await app.request(`/api/nodes/${(await note(`${title}-${s}`))!.id}/attributes/author`,
        { method, headers: { origin: "http://localhost", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) })).status).toBeLessThan(300);
      const other = (await note(`other-${s}`))!.id;
      await field("moved", "PUT", { value: other, value_type: "node_ref" });
      await field("typed", "PUT", { value: "my own words" });
      await field("removed", "DELETE");
      const answer = several ? await send(source, books, { relations_only: true }) : await send(source, [...books, ...targets]);
      expect(answer).toMatchObject({ relations_resolved: 1, relations_unresolved: 0 });
      expect({
        moved: (await attribute(`moved-${s}`, "author"))?.value,
        typed: (await attribute(`typed-${s}`, "author"))?.value,
        removed: (await attribute(`removed-${s}`, "author"))?.value,
        kept: (await attribute(`kept-${s}`, "author"))?.value,
      }).toEqual({ moved: other, typed: "my own words", removed: undefined, kept: (await note(`author-${s}`))!.id });
    });
  }

  it("an unchanged file whose relation is still text is linked when imported again", async () => {
    const s = randomUUID().slice(0, 8), source = { id: randomUUID(), name: "rel-again" };
    const book = exported(`book-${s}`, `author: "[[author-${s}]]"\nalso: ["[[author-${s}]]"]\n`);
    expect(await send(source, [book])).toMatchObject({ relations_resolved: 0, relations_unresolved: 2 });
    const both = [book, exported(`author-${s}`)];
    expect(await send(source, both)).toMatchObject({ imported: 1, unchanged: 1, relations_resolved: 2 });
    expect((await attribute(`book-${s}`, "also"))!.value_type).toBe("node_ref");
    expect(await send(source, both)).toMatchObject({ unchanged: 2, relations_resolved: 0, relations_unresolved: 0 });
  });

  it("a note near the size cap whose unusable tag name pushes it over is skipped alone", async () => {
    const s = randomUUID().slice(0, 8), source = { id: randomUUID(), name: "cap" };
    const head = `---\ntags: ["#x"]\n---\n`;
    const big = { path: `big-${s}.md`, content: head + "x".repeat(NODE_MARKDOWN_MAX - 5) };
    const result = await send(source, [{ path: `a-${s}.md`, content: "a" }, big, { path: `c-${s}.md`, content: "c" }]);
    expect(result).toMatchObject({ imported: 2, skipped: 1, conflicts: [{ path: big.path, reason: "too_large" }] });
  });

  it("a new tag under a tag with an old unusable name is still made, and renaming the old one changes nothing", async () => {
    const s = randomUUID().slice(0, 8), source = { id: randomUUID(), name: "old-tag" };
    const old = (await seedQ<{ id: string }>(`INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
      VALUES ($1,'manual','class_tag',$2,$2,'') RETURNING id::text`, [ws, `old:${s}`])).rows[0]!.id;
    const content = `---\ntags: ["old:${s}/new-${s}"]\n---\nbody\n`;
    expect(await importFile(`child-${s}.md`, content, source)).toMatchObject({ imported: 1, tags_skipped: [] });
    expect(await tags((await note(`child-${s}`))!.id)).toEqual([`new-${s}`]);
    await seedQ(`UPDATE content_nodes SET title=$2 WHERE id=$1`, [old, `renamed-${s}`]);
    expect(await importFile(`child-${s}.md`, content, source)).toMatchObject({ unchanged: 1, updated: 0, tags_skipped: [] });
    // A newly written unusable name is still recorded.
    const added = `---\ntags: ["old:${s}/new-${s}", "#more"]\n---\nbody\n`;
    expect(await importFile(`child-${s}.md`, added, source)).toMatchObject({ updated: 1 });
  });
});
