// 「拆成幾則」 (docs/architecture/proposals/split-large-note-2026-12-05.md): a large note cut into child notes as
// one restorable event; the preview and the split agree; anything that points into a place of the note refuses
// the split with nothing written; one restore gives back the one note exactly.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { createHash, randomUUID } from "node:crypto";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { createNote } from "../services/noteCreate.js";
import { listNoteVersions } from "../services/history/noteVersions.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

const database = process.env.DATABASE_URL ?? "";
const isTestDb = /_test\b/.test(database);
let workspaceId = "";
let actor: ActorCtx = { id: "split-admin", name: "Split", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
registerShippedModules();

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const post = (path: string, body: unknown) =>
  app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const note = async (title: string, markdown: string) =>
  String((await createNote({ actor, workspaceId, title, markdown, event: { uiContext: "test" } })).node.id);
const row = async (id: string) => (await q<{ title: string; markdown: string; parent_id: string | null; deleted_at: string | null }>(
  `SELECT title, markdown, parent_id::text, deleted_at::text FROM content_nodes WHERE id = $1`, [id])).rows[0]!;
const liveChildren = async (id: string) => (await q<{ id: string; title: string }>(
  `SELECT id::text, title FROM content_nodes WHERE parent_id = $1 AND deleted_at IS NULL ORDER BY order_key, id`, [id])).rows;
const linksFrom = async (id: string) => (await q<{ target: string }>(
  `SELECT target_node_id::text AS target FROM node_edges WHERE source_node_id = $1 AND origin = 'wikilink' AND status = 'active' ORDER BY target_node_id`, [id])).rows.map((r) => r.target);

/** A note of about `chars` characters in sections of `##` headings: bookmarks under categories. */
function bigNote(chars: number, tag: string): string {
  let md = "";
  for (let n = 0; md.length < chars; n++) {
    md += `## 分類 ${tag} ${n}\n\n${"- [網站](https://example.com/page) 一段說明文字\n".repeat(40)}\n`;
  }
  return md;
}
const byH2 = { kind: "heading", level: 2 } as const;
type Done = { note: { markdown: string }; child_ids: string[]; event_id: string };

describe.skipIf(!isTestDb)("split a large note (DB)", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('Split',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
  });

  it("previews, splits into children with a contents list, and one restore gives back the note exactly", async () => {
    const tag = randomUUID().slice(0, 6);
    const md = bigNote(220_000, tag);
    const title = `書籤-${tag}`;
    const source = await note(title, md);
    // A note linking to the big one as a whole: still pointing at it after the split, and after the undo.
    const reader = await note(`讀者-${tag}`, `見 [[${title}]]\n`);
    const before = { body: (await row(source)).markdown, readerLinks: await linksFrom(reader) };

    const preview = await post(`/nodes/${source}/split`, { by: byH2, keep: "toc", body_hash: hash(md), dry_run: true, numbered_title: "第 {n} 段" });
    expect(preview.status).toBe(200);
    const shown = await preview.json() as { parts: Array<{ title: string; lines: number }>; blockers: Record<string, unknown> };
    expect(shown.parts.length).toBeGreaterThan(50);
    expect(shown.parts[0]).toEqual({ title: `分類 ${tag} 0`, lines: 43 });
    expect(shown.blockers).toEqual({ links: { notes: [], hidden_count: 0 }, own_links: 0, paragraphs: 0, pages: false });
    expect(await liveChildren(source)).toEqual([]); // the preview wrote nothing
    const res = await post(`/nodes/${source}/split`, { by: byH2, keep: "toc", body_hash: hash(md) });
    expect(res.status).toBe(200);
    const done = await res.json() as Done;
    const children = await liveChildren(source);
    expect(children.map((c) => c.id)).toEqual(done.child_ids);
    expect(children.map((c) => c.title)).toEqual(shown.parts.map((p) => p.title));
    // The note is now its contents list, each line a link that resolves to its child.
    expect((await row(source)).markdown).toBe(`${children.map((c) => `- [[${c.title}]]`).join("\n")}\n`);
    expect(await linksFrom(source)).toEqual([...done.child_ids].sort());
    expect((await row(done.child_ids[1]!)).markdown).toBe(`## 分類 ${tag} 1\n\n${"- [網站](https://example.com/page) 一段說明文字\n".repeat(40).trimEnd()}`);
    // Every character of the old text is in one of the children (nothing lost but the blank lines between parts).
    const joined = (await Promise.all(done.child_ids.map(async (id) => (await row(id)).markdown))).join("\n");
    expect(joined.replace(/\s+/g, "")).toBe(md.replace(/\s+/g, ""));
    expect(await linksFrom(reader)).toEqual(before.readerLinks);
    // One save in the note's history.
    const versions = await listNoteVersions(workspaceId, actor, source, { raw: true }) ?? [];
    const contents = (await row(source)).markdown;
    expect(versions.filter((v) => v.markdown === contents)).toHaveLength(1);

    // One undo, all of it: the text, and the children gone.
    expect(await restoreEvent(done.event_id, { actor, workspaceId, cascade: true })).toMatchObject({ restored: true });
    expect((await row(source)).markdown).toBe(before.body);
    expect(await liveChildren(source)).toEqual([]);
    expect(await linksFrom(reader)).toEqual(before.readerLinks);
  }, 120_000);

  it("keeps the first part when asked, and names untitled parts by number", async () => {
    const tag = randomUUID().slice(0, 6);
    const md = `開頭的說明 ${tag}\n\n${bigNote(30_000, tag)}`;
    const source = await note(`保留-${tag}`, md);
    const res = await post(`/nodes/${source}/split`, { by: { kind: "lines", size: 300 }, keep: "first", body_hash: hash(md), numbered_title: "第 {n} 段" });
    expect(res.status).toBe(200);
    const done = await res.json() as Done;
    const children = await liveChildren(source);
    expect(children[0]!.title).toBe("第 2 段");
    const parent = (await row(source)).markdown;
    expect(parent.startsWith(`開頭的說明 ${tag}`)).toBe(true);
    expect(parent.trimEnd().endsWith(`- [[${children.at(-1)!.title}]]`)).toBe(true);
    expect(await restoreEvent(done.event_id, { actor, workspaceId, cascade: true })).toMatchObject({ restored: true });
    expect((await row(source)).markdown).toBe(md);
  });

  it("a child title never answers to another note the contents list could open", async () => {
    const tag = randomUUID().slice(0, 6);
    await note(`分類 ${tag} 0`, "已經有這則了\n");
    const md = bigNote(8_000, tag);
    const source = await note(`同名-${tag}`, md);
    const res = await post(`/nodes/${source}/split`, { by: byH2, keep: "toc", body_hash: hash(md) });
    expect(res.status).toBe(200);
    const titles = (await liveChildren(source)).map((c) => c.title);
    expect(titles[0]).toBe(`分類 ${tag} 0 (2)`);
  });

  it("refuses, writing nothing, when another note links into a heading of the note", async () => {
    const tag = randomUUID().slice(0, 6);
    const md = bigNote(8_000, tag);
    const title = `被引用-${tag}`;
    const source = await note(title, md);
    const other = await note(`引用者-${tag}`, `看 [[${title}#分類 ${tag} 3]]\n`);
    const body = { by: byH2, keep: "toc", body_hash: hash(md) };

    const preview = await (await post(`/nodes/${source}/split`, { ...body, dry_run: true })).json() as { blockers: { links: { notes: Array<{ id: string }> } } };
    expect(preview.blockers.links.notes.map((n) => n.id)).toEqual([other]);

    const res = await post(`/nodes/${source}/split`, body);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "split_blocked", links: { notes: [{ id: other }] } });
    expect((await row(source)).markdown).toBe(md);
    expect(await liveChildren(source)).toEqual([]);
  });

  it("refuses when the note's own links would break, or a paragraph carries its own tags", async () => {
    const tag = randomUUID().slice(0, 6);
    const own = `${bigNote(4_000, tag)}\n見 [[#分類 ${tag} 0]]\n`;
    const a = await note(`自己-${tag}`, own);
    const r1 = await post(`/nodes/${a}/split`, { by: byH2, keep: "toc", body_hash: hash(own) });
    expect(r1.status).toBe(409);
    expect(await r1.json()).toMatchObject({ error: "split_blocked", own_links: 1 });

    const tagged = `## 一\n\n重點 {考點${tag}}\n\n## 二\n\nb\n`;
    const b = await note(`標籤-${tag}`, tagged);
    const r2 = await post(`/nodes/${b}/split`, { by: byH2, keep: "toc", body_hash: hash(tagged) });
    expect(r2.status).toBe(409);
    expect(await r2.json()).toMatchObject({ error: "split_blocked", paragraphs: 1 });
    expect((await row(b)).markdown).toBe(tagged);
  });

  it("refuses a note that changed since the preview, and a cut that makes one part", async () => {
    const tag = randomUUID().slice(0, 6);
    const md = bigNote(4_000, tag);
    const source = await note(`改過-${tag}`, md);
    const stale = await post(`/nodes/${source}/split`, { by: byH2, keep: "toc", body_hash: hash(`${md}x`) });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: "note_changed" });
    const one = await post(`/nodes/${source}/split`, { by: { kind: "heading", level: 1 }, keep: "toc", body_hash: hash(md) });
    expect(one.status).toBe(422);
    expect(await one.json()).toMatchObject({ error: "nothing_to_split" });
    expect(await liveChildren(source)).toEqual([]);
  });

  it("undoing after a child was edited puts that child, edit and all, in the trash: nothing is overwritten", async () => {
    // The undo of a created note is the shared one (restoreEvent: a create's inverse is a delete, from which the
    // trash brings it back) — the same as 「變成子筆記」. The edit is not lost; the proposal lists a refusal here as next.
    const tag = randomUUID().slice(0, 6);
    const md = bigNote(4_000, tag);
    const source = await note(`之後改-${tag}`, md);
    const done = await (await post(`/nodes/${source}/split`, { by: byH2, keep: "toc", body_hash: hash(md) })).json() as Done;
    const child = done.child_ids[0]!;
    const res = await app.request(`/nodes/${child}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ markdown: `${(await row(child)).markdown}\n後來加的` }),
    });
    expect(res.status).toBe(200);
    expect(await restoreEvent(done.event_id, { actor, workspaceId, cascade: true })).toMatchObject({ restored: true });
    expect((await row(source)).markdown).toBe(md);
    const trashed = await row(child);
    expect(trashed.deleted_at).not.toBeNull();
    expect(trashed.markdown).toContain("後來加的");
  });
  // Why the app never sends a save made from the text a split cut (frontend lib/data/queuedSplit.ts): the server
  // merges it like any save from an older text, the later write winning where both changed the same paragraphs, and a
  // split changed every one. So a line edited inside the text brings the whole text back, beside the child notes
  // that now hold the same parts, and the contents list is asked about. (Only text added after the last line merges
  // cleanly, below the contents list.) The first heading may stay the contents list's link: it is that heading
  // rewritten, which the late save did not touch.
  it("a save made from the text before the split brings the whole text back beside the children", async () => {
    const tag = randomUUID().slice(0, 6);
    const md = bigNote(4_000, tag);
    const source = await note(`合併-${tag}`, md);
    const done = await (await post(`/nodes/${source}/split`, { by: byH2, keep: "toc", body_hash: hash(md) })).json() as Done;
    const typed = md.replace("一段說明文字\n", "一段說明文字（拆分排隊後才改的）\n");
    const res = await app.request(`/nodes/${source}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ markdown: typed, base_markdown: md }),
    });
    expect(res.status).toBe(200);
    const lines = (text: string) => text.split("\n").filter(Boolean);
    const [first, ...rest] = lines((await row(source)).markdown);
    expect([`## 分類 ${tag} 0`, `- [[分類 ${tag} 0]]`]).toContain(first);
    expect(rest).toEqual(lines(typed).slice(1));
    const asked = await q(`SELECT 1 FROM domain_events WHERE target_id=$1 AND event_type='BODY_CONFLICT'`, [source]);
    expect(asked.rows).toHaveLength(1);
    expect((await liveChildren(source)).map((c) => c.id)).toEqual(done.child_ids);
  });

  it("only someone who may edit the note can split it: a viewer is refused, an editor of the same space is not", async () => {
    const tag = randomUUID().slice(0, 6);
    const md = bigNote(4_000, tag);
    const spaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [workspaceId])).rows[0]!.id;
    const source = String((await createNote({ actor, workspaceId, title: `共用-${tag}`, markdown: md, spaceId, event: { uiContext: "test" } })).node.id);
    const admin = actor;
    try {
      actor = await persistActor(workspaceId, { id: "", name: `viewer ${tag}`, role: "viewer", type: "human" });
      const refused = await post(`/nodes/${source}/split`, { by: byH2, keep: "toc", body_hash: hash(md) });
      expect(refused.status).toBe(403);
      expect((await row(source)).markdown).toBe(md);
      expect(await liveChildren(source)).toEqual([]);

      actor = await persistActor(workspaceId, { id: "", name: `editor ${tag}`, role: "editor", type: "human" });
      const allowed = await post(`/nodes/${source}/split`, { by: byH2, keep: "toc", body_hash: hash(md) });
      expect(allowed.status).toBe(200);
      expect((await liveChildren(source)).length).toBeGreaterThan(1);
    } finally { actor = admin; }
  });
});
