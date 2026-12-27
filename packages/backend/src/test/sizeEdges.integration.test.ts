// What this server takes, it must give back: a file or a note at the edge of a size cap (one under, exactly at, one over) is stored or refused with a stated
// reason, and everything stored comes back from the person's own backup and passes the caps the other doors hold (services/backupFile.ts openBackup,
// services/media.ts restoreMediaFile, routes/peer.ts PUT /media). SAFETY: only runs against a *_test database; skips otherwise.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import { q, getWorkspaceId } from "../db.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));
import { MEDIA_TYPES, NODE_MARKDOWN_MAX, NODE_TITLE_MAX, makePatch } from "@onden/markdown";
import { STICKER_LIMITS } from "@onden/markdown/ink";
import { apiOnError } from "../httpError.js";
import backupRouter from "../routes/backup.js";
import mediaRouter from "../routes/media.js";
import nodesRouter from "../routes/nodes.js";
import { STATIC_FILE_MAX_BYTES, oversizeMediaIds } from "../modules/website/publishing/fileLimit.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import { recordMediaFile, storedBytesOf } from "../services/mediaCatalog.js";
import { MAX_JSON_BYTES } from "../services/backupFile.js";
import { createNote } from "../services/noteCreate.js";
import { updateNode } from "../services/nodeUpdate.js";
import { createStandaloneTask } from "../services/standaloneTasks.js";
import { openZip, writeZip } from "../services/zip.js";
import { createTaskNode } from "../services/tasksStore.js";
import { restoreEvent } from "../services/eventRestore/index.js";
import { namingNotesFollow } from "../services/spaces.js";
import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
import { pushRequests } from "../spine/pushRequests.js";
import type { WirePage } from "../spine/bundlePieces.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { applyAndWait } from "./helpers/restoreJob.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";

registerShippedModules();
const SLOW = 180_000;
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const created: string[] = [];

/** A person alone in a workspace of their own: what they store is all their backup holds. */
async function person() {
  ownWorkspace = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Test', $1) RETURNING id::text`, [`size-edges-${randomUUID()}`])).rows[0]!.id;
  const ws = await getWorkspaceId();
  const actor: ActorCtx = await persistActor(ws, { id: "", name: `Edge ${randomUUID().slice(0, 6)}`, type: "human", role: "editor" });
  await setWorkspaceOwner(ws, actor.id);
  const space = await makeSpace(ws, "A", [{ id: actor.id, permission: "edit" }]);
  const app = new Hono<{ Variables: { actor: ActorCtx } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
  app.route("/api/backup", backupRouter); app.route("/api/media", mediaRouter); app.route("/api/nodes", nodesRouter);
  const upload = async (name: string, bytes: Buffer) => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array(bytes)], name));
    const res = await app.request("/api/media", { method: "POST", body: form });
    const body = await res.json() as { url?: string; error?: string; max_bytes?: number };
    const file = body.url?.split("/").pop();
    if (file) created.push(join(MEDIA_DIR, file));
    return { status: res.status, error: body.error, file };
  };
  /** The person's own backup, restored into a new empty space; `lose`: media files gone from disk before it. */
  const download = async (): Promise<Buffer> => Buffer.from(await (await app.request("/api/backup/full.zip")).arrayBuffer());
  const backupAndRestore = async (lose: string[] = [], edit?: (name: string, text: string) => string) => {
    let zip = await download();
    if (edit) zip = await editBackup(zip, edit);
    for (const file of lose) rmSync(join(MEDIA_DIR, file));
    const to = await makeSpace(ws, `B ${randomUUID().slice(0, 6)}`, [{ id: actor.id, permission: "edit" }]);
    const up = await app.request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
    if (up.status !== 200) return { to, stage: "upload", answer: await up.text() };
    const res = await applyAndWait(app, ((await up.json()) as { upload_id: string }).upload_id, to, "empty");
    return { to, stage: res.status === 200 ? "restored" : "apply", answer: await res.text() };
  };
  /** A backup of the space, `change` made to it, then that backup merged into the same space. */
  const merge = async (change: () => Promise<void>, parent?: { id: string; title: string }) => {
    const zip = await download();
    await change();
    const up = await app.request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
    const res = await applyAndWait(app, ((await up.json()) as { upload_id: string }).upload_id, space, "merge", parent);
    return { stage: res.status === 200 ? "restored" : "apply", answer: await res.text() };
  };
  const bodies = async (space: string) => Object.fromEntries((await q<{ title: string; markdown: string }>(
    `SELECT title, markdown FROM content_nodes WHERE space_id = $1 AND node_type <> 'class_tag'`, [space])).rows.map((r) => [r.title, sha(r.markdown)]));
  const note = async (title: string, markdown: string) => String((await createNote({ actor, workspaceId: ws, title, markdown, spaceId: space, parentId: null, event: { uiContext: "test.edges" } })).node.id);
  return { ws, actor, space, app, upload, backupAndRestore, merge, bodies, note };
}

/** `zip` with each note sidecar's text passed through `edit`, and no hashes in the manifest (they are optional). */
async function editBackup(zip: Buffer, edit: (name: string, text: string) => string): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), "size-edges-"));
  writeFileSync(join(dir, "in.zip"), zip);
  const reader = await openZip(join(dir, "in.zip"));
  const out = writeZip({ sha256: false });
  const saving = pipeline(out.stream, createWriteStream(join(dir, "out.zip")));
  for (const entry of reader.entries) {
    const chunks: Buffer[] = [];
    for await (const chunk of await reader.openEntry(entry)) chunks.push(chunk as Buffer);
    let bytes: Buffer = Buffer.concat(chunks);
    if (entry.name === ".onden/manifest.json") bytes = Buffer.from(JSON.stringify({ ...JSON.parse(bytes.toString()), sha256: undefined }));
    else if (entry.name.startsWith(".onden/notes/")) bytes = Buffer.from(edit(entry.name, bytes.toString()));
    await out.add(entry.name, bytes);
  }
  await out.finish(); await saving; reader.close();
  const edited = readFileSync(join(dir, "out.zip"));
  rmSync(dir, { recursive: true, force: true });
  return edited;
}

describe.skipIf(!isTestDatabase())("the size caps at their edges", () => {
  beforeAll(async () => { await person(); });
  afterAll(() => { for (const p of created) if (existsSync(p)) rmSync(p, { force: true }); });

  const svgOf = (bytes: number) => { const [a, b] = ['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="9" height="9"/><desc>', "</desc></svg>"]; return Buffer.from(a + "x".repeat(bytes - a.length - b.length) + b); };
  const headed = (head: string) => (bytes: number) => { const b = Buffer.alloc(bytes, 0x61); b.write(head, "latin1"); return b; };
  it.each([[".svg", svgOf], [".ico", headed("\x00\x00\x01\x00")], [".docx", headed("PK\x03\x04")]] as const)(
    "an attachment %s one byte under its cap and exactly at it is stored and comes back from a backup; one byte over is refused", async (ext, make) => {
      const p = await person();
      const cap = MEDIA_TYPES[ext]!.maxBytes;
      const files: string[] = [];
      for (const bytes of [cap - 1, cap]) {
        const res = await p.upload(`edge${ext}`, make(bytes));
        expect(res.status, `${ext} of ${bytes}`).toBe(200);
        expect(statSync(join(MEDIA_DIR, res.file!)).size).toBe(bytes);
        files.push(res.file!);
      }
      expect(await p.upload(`edge${ext}`, make(cap + 1))).toMatchObject({ status: 413, error: "file_too_large" });
      await p.note("Holds them", files.map((f) => `[f](/api/media/${f})`).join("\n\n"));
      const back = await p.backupAndRestore(files);
      expect(back.stage, back.answer).toBe("restored");
      expect(files.map((f) => existsSync(join(MEDIA_DIR, f)) && statSync(join(MEDIA_DIR, f)).size)).toEqual([cap - 1, cap]);
    }, SLOW);

  it("an SVG taken under its cap is not stored over it: the cleaning may write it longer, and a stored file over its cap makes the whole backup unrestorable", async () => {
    const p = await person();
    const cap = MEDIA_TYPES[".svg"]!.maxBytes;
    // `>` in text is legal XML and is written back as `&gt;`
    const raw = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="9" height="9"/><desc>${"a > b ".repeat(300_000)}</desc></svg>`);
    expect(raw.length).toBeLessThan(cap);
    const res = await p.upload("arrows.svg", raw);
    // stored within the cap, or refused for its size: not for something else about this file
    if (res.status !== 200) expect(res.error).toBe("file_too_large");
    await p.note("Other work", "must come back");
    if (res.status === 200) await p.note("Drawing", `![](/api/media/${res.file})`);
    const back = await p.backupAndRestore();
    expect({ stage: back.stage, storedWithinCap: res.status !== 200 || statSync(join(MEDIA_DIR, res.file!)).size <= cap }, back.answer.slice(0, 400)).toEqual({ stage: "restored", storedWithinCap: true });
  }, SLOW);

  it("a note exactly at the body and title caps is saved, edited and comes back from a backup unchanged; one character over is refused with too_large", async () => {
    const p = await person();
    const title = "T".repeat(NODE_TITLE_MAX);
    const id = await p.note(title, "字".repeat(NODE_MARKDOWN_MAX - 1));
    const patch = (body: unknown) => p.app.request(`/api/nodes/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await patch({ markdown: "字".repeat(NODE_MARKDOWN_MAX) })).status).toBe(200);
    const over = await patch({ markdown: "字".repeat(NODE_MARKDOWN_MAX + 1) });
    expect(over.status, "over the cap").toBeGreaterThanOrEqual(400);
    const back = await p.backupAndRestore();
    expect(back.stage, back.answer.slice(0, 400)).toBe("restored");
    expect(await p.bodies(back.to)).toEqual(await p.bodies(p.space));
  }, SLOW);

  it("a note already stored over the cap (from before the caps, or taken from another device) does not stop the rest of the backup, and is not dropped without a word", async () => {
    const p = await person();
    await p.note("Other work", "must come back");
    const id = await p.note("Too long", "short for now");
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [id, "字".repeat(NODE_MARKDOWN_MAX + 1)]);
    const back = await p.backupAndRestore();
    expect(back.stage, back.answer.slice(0, 600)).toBe("restored");
    expect(await p.bodies(back.to)).toEqual(await p.bodies(p.space));
  }, SLOW);

  it("a note over the cap takes any save that does not make it longer, refuses a longer one with too_large, and comes back from a backup as edited, still editable", async () => {
    const p = await person();
    const over = "字".repeat(NODE_MARKDOWN_MAX + 10);
    const id = await p.note("Too long", "short for now");
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [id, over]);
    const patch = async (note: string, body: unknown) => {
      const res = await p.app.request(`/api/nodes/${note}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, error: ((await res.json()) as { error?: string }).error };
    };
    const stored = async (note: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [note])).rows[0]!.markdown;
    // the title alone, the same length, then a patch that shortens it (still over)
    expect((await patch(id, { title: "Still too long" })).status).toBe(200);
    const same = `改${over.slice(1)}`;
    expect((await patch(id, { markdown: same, base_markdown: over })).status).toBe(200);
    const shorter = same.slice(0, -3);
    expect((await patch(id, { markdown_patch: makePatch(same, shorter) })).status).toBe(200);
    for (const body of [{ markdown: `${shorter}!`, base_markdown: shorter }, { markdown_patch: makePatch(shorter, `${shorter}!`) }]) {
      expect(await patch(id, body)).toEqual({ status: 400, error: "too_large" });
    }
    // a preview (an AI's suggestion) is refused as the save would be
    const preview = (markdown: string) => updateNode(p.ws, id, { markdown }, { actor: p.actor, baseMarkdown: shorter, dryRun: true });
    await expect(preview(`${shorter}!`)).rejects.toMatchObject({ code: "too_large" });
    await expect(preview(shorter.slice(1))).resolves.toMatchObject({ eventId: "(dry-run)" });
    expect(await stored(id)).toBe(shorter);

    const back = await p.backupAndRestore();
    expect(back.stage, back.answer.slice(0, 600)).toBe("restored");
    expect(await p.bodies(back.to)).toEqual(await p.bodies(p.space));
    const copy = (await q<{ id: string }>(`SELECT id FROM content_nodes WHERE space_id = $1 AND title = 'Still too long'`, [back.to])).rows[0]!.id;
    expect((await patch(copy, { markdown: shorter.slice(1), base_markdown: shorter })).status).toBe(200);
  }, SLOW);

  it("an over-cap note comes back as it was in every shape: with a task line, as a task of its own, with an over-cap title; and the copy of a note with a title at the cap fits", async () => {
    const p = await person();
    const long = "字".repeat(NODE_MARKDOWN_MAX + 1);
    const lines = await p.note("Lines", "short");
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [lines, `- [ ] buy milk\n\n${long}`]);
    const titled = await p.note("Titled", "short");
    await seedQ(`UPDATE content_nodes SET title = $2 WHERE id = $1`, [titled, "T".repeat(NODE_TITLE_MAX + 7)]);
    const task = await createStandaloneTask({ actor: p.actor, workspaceId: p.ws, spaceId: p.space, title: "Task", markdown: "short", fields: {}, uiContext: "test.edges" });
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [task, long]);
    const back = await p.backupAndRestore();
    expect(back.stage, back.answer.slice(0, 600)).toBe("restored");
    expect(JSON.parse(back.answer).skipped.notes).toBeUndefined();
    expect(await p.bodies(back.to)).toEqual(await p.bodies(p.space));

    // a merge into the same space after the note changed: a copy is added, and its suffix does not push the title over
    const capped = await p.note("C".repeat(NODE_TITLE_MAX), "as backed up");
    const merged = await p.merge(async () => { await seedQ(`UPDATE content_nodes SET markdown = 'changed here' WHERE id = $1`, [capped]); });
    expect(merged.stage, merged.answer.slice(0, 600)).toBe("restored");
    expect((await q<{ n: number }>(`SELECT count(*)::int AS n FROM content_nodes WHERE space_id = $1 AND markdown = 'as backed up'`, [p.space])).rows[0]!.n).toBe(1);
  }, SLOW);

  it("over a cap, anchors a backup holds come back up to the cap and no further (another device takes none past it)", async () => {
    const p = await person();
    const id = await p.note("Anchored", "short");
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [id, `early\n\n${"字".repeat(NODE_MARKDOWN_MAX)}\n\nlate`]);
    const spans = [{ id: "early1", from: 0, to: 5 }, { id: "late01", from: NODE_MARKDOWN_MAX + 9, to: NODE_MARKDOWN_MAX + 13 }];
    const back = await p.backupAndRestore([], (name, text) => (name.includes(id) ? JSON.stringify({ ...JSON.parse(text), anchors: spans }) : text));
    expect(back.stage, back.answer.slice(0, 600)).toBe("restored");
    expect((await q<{ from: number }>(`SELECT a.from_utf16 AS from FROM block_anchors a JOIN content_nodes c ON c.id = a.note_id WHERE c.space_id = $1 ORDER BY 1`, [back.to])).rows).toEqual([{ from: 0 }]);
  }, SLOW);

  it("undoing a restore that brought back a task with an over-cap title takes all of it away again", async () => {
    const p = await person();
    const host = await p.note("Host", "host body");
    const task = await createTaskNode({ followNamingNotes: namingNotesFollow, workspaceId: p.ws, actor: p.actor, hostId: host, title: "Task", uiContext: "test.edges" });
    await seedQ(`UPDATE content_nodes SET title = $2, markdown = 'small body' WHERE id = $1`, [task, "T".repeat(NODE_TITLE_MAX + 400)]);
    const back = await p.backupAndRestore();
    expect(back.stage, back.answer.slice(0, 600)).toBe("restored");
    const undone = await restoreEvent(JSON.parse(back.answer).event_id, { actor: p.actor, workspaceId: p.ws, cascade: true });
    expect("restored" in undone, JSON.stringify(undone)).toBe(true);
    expect((await q(`SELECT 1 FROM content_nodes WHERE space_id = $1 AND deleted_at IS NULL`, [back.to])).rows).toEqual([]);
  }, SLOW);

  // The undo writes the longer text back through services/eventRestore/restore.ts, which does not say the app held it (`held`).
  itFailsBecause(/note body exceeds/)("undoing a restore that replaced an over-cap note with a shorter version puts the longer one back", async () => {
    const p = await person();
    const parent = await p.note("Session", "parent");
    const child = String((await createNote({ actor: p.actor, workspaceId: p.ws, title: "Child", markdown: "shorter", parentId: parent, event: { uiContext: "backup.restore" } })).node.id);
    const long = "字".repeat(NODE_MARKDOWN_MAX + 1);
    const merged = await p.merge(async () => { await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [child, long]); }, { id: parent, title: "Session" });
    expect(merged.stage, merged.answer.slice(0, 600)).toBe("restored");
    expect(JSON.parse(merged.answer).superseded).toBe(1);
    await restoreEvent(JSON.parse(merged.answer).event_id, { actor: p.actor, workspaceId: p.ws, cascade: true });
    expect((await q<{ n: number }>(`SELECT length(markdown)::int AS n FROM content_nodes WHERE id = $1`, [child])).rows[0]!.n).toBe(long.length);
  }, SLOW);

  it("a note whose text cannot be stored at all is left out and named; its child and every other note come back", async () => {
    const p = await person();
    await p.note("Other work", "must come back");
    const bad = await p.note("Broken note", "placeholder");
    await createNote({ actor: p.actor, workspaceId: p.ws, title: "Child of it", markdown: "child", parentId: bad, event: { uiContext: "test.edges" } });
    const back = await p.backupAndRestore([], (name, text) => (name.includes(bad) ? text.replace('"placeholder"', '"half a \\ud800 pair"') : text));
    expect(back.stage, back.answer.slice(0, 600)).toBe("restored");
    expect(JSON.parse(back.answer).skipped.notes).toEqual(["Broken note"]);
    expect(Object.keys(await p.bodies(back.to)).sort()).toEqual(["Child of it", "Other work"]);
  }, SLOW);

  it("an SVG already stored over its cap (cleaned longer, before uploads were held to it) comes back byte for byte", async () => {
    const p = await person();
    const file = `${randomUUID().replaceAll("-", "")}.svg`;
    const [a, b] = ['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><desc>', "</desc></svg>"];
    const stored = Buffer.from(a + "a &gt; b ".repeat(Math.ceil(MEDIA_TYPES[".svg"]!.maxBytes / 9) + 100) + b);
    expect(stored.length).toBeGreaterThan(MEDIA_TYPES[".svg"]!.maxBytes);
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(join(MEDIA_DIR, file), stored);
    created.push(join(MEDIA_DIR, file));
    await recordMediaFile({ workspaceId: p.ws, filename: file, bytes: storedBytesOf(stored), uploader: p.actor.id, origin: "upload", spaceId: p.space });
    await p.note("Drawing", `![](/api/media/${file})`);
    const back = await p.backupAndRestore([file]);
    expect(back.stage, back.answer.slice(0, 600)).toBe("restored");
    expect(JSON.parse(back.answer).skipped.attachments_too_large).toBe(0);
    expect(readFileSync(join(MEDIA_DIR, file)).equals(stored)).toBe(true);
  }, SLOW);

  it("a person's stickers, each within a sticker's own limit, never add up to a backup that cannot be restored (they all travel in one extras.json)", async () => {
    const p = await person();
    await p.note("Other work", "must come back");
    const points = Array.from({ length: 180 }, (_, i) => [100.25 + i, 200.5 + i, 0.52]);
    const strokes: unknown[] = [];
    for (let n = 0, size = 200; ; n++) {
      const stroke = { id: `s${n}`, tool: "pen", color: "#111111", size: 2, points };
      size += JSON.stringify(stroke).length + 1;
      if (size > STICKER_LIMITS.contentBytes || n >= STICKER_LIMITS.strokes) break;
      strokes.push(stroke);
    }
    const content = JSON.stringify({ v: 1, box: { w: 400, h: 400 }, ink: { strokes, shapes: [] }, texts: [], images: [] });
    expect(Buffer.byteLength(content)).toBeLessThanOrEqual(STICKER_LIMITS.contentBytes);
    await seedQ(`INSERT INTO stickers (id, workspace_id, actor_id, name, content) SELECT gen_random_uuid(), $1, $2, 'sticker ' || n, $3::jsonb FROM generate_series(1, $4::int) n`,
      [p.ws, p.actor.id, content, Math.ceil(MAX_JSON_BYTES / Buffer.byteLength(content)) + 1]);
    const back = await p.backupAndRestore();
    expect(back.stage, back.answer.slice(0, 400)).toBe("restored");
  }, SLOW);

  it("the static host's file limit: exactly at it goes, one byte over is left out", () => {
    const path = (c: string) => `media/${c.repeat(32)}.pdf`;
    const over = oversizeMediaIds([{ path: path("a"), bytes: STATIC_FILE_MAX_BYTES - 1 }, { path: path("b"), bytes: STATIC_FILE_MAX_BYTES }, { path: path("c"), bytes: STATIC_FILE_MAX_BYTES + 1 }]);
    expect([...over]).toEqual([`${"c".repeat(32)}.pdf`]);
  });

  it("a push is cut so that every request is within the bound and no page is lost, whatever the pages' sizes around it", () => {
    const max = 20_000;
    const pageOf = (n: number, bytes: number, fill: string) => { const p = { page: n, items: "" }; const room = bytes - Buffer.byteLength(JSON.stringify(p)); p.items = fill.repeat(Math.max(0, Math.floor(room / Buffer.byteLength(fill)))); return p as unknown as WirePage; };
    for (const fill of ["x", "長", "😀"]) for (const first of [1_000, 9_000, 18_970]) for (let d = -4; d <= 4; d++) {
      const pages = [pageOf(0, first, fill), pageOf(1, max - 1024 - first - 2 + d, fill), pageOf(2, 300, fill), pageOf(3, max - 1026 + d, fill)];
      const requests = pushRequests(pages, max);
      expect(requests.flatMap((r) => r.pages)).toEqual(pages);
      expect(requests.map((r) => !!r.more)).toEqual(requests.map((_, i) => i < requests.length - 1));
      for (const r of requests) expect(Buffer.byteLength(JSON.stringify({ ...r, turn: "t".repeat(43), next: "n".repeat(43) }))).toBeLessThanOrEqual(max);
    }
  });
});
