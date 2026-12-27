// The world and the model of the random attachment test (test/properties/attachmentLifecycle.property.integration.test.ts): one workspace with three people and two
// shared spaces, and every step a person takes with attachments, through the real routes. The model says, after each step, which files must still be stored
// (byte for byte), which must be gone, and who may fetch each one; it is built from what was asked for, never from the product's answer, except for the notes a
// restore makes (their ids and texts are read back).
//
// Who may read a file (services/mediaAccess.ts): its uploader always; else the members of the space of the note that owns it (the first note saved with it, and after
// that note is deleted for good the oldest note of the same space that still names it); a visitor nobody (nothing here is published). A file no note ever named is its
// uploader's alone. When it must be gone (services/purgedContent.ts): a permanent delete takes the files its note named (now or in an earlier saved text) or owned,
// unless a note that stays names it now or in an earlier saved text.
//
// A step is plain data naming things by the names this file gave them (notes n0, n1…, files f0, f1…, spaces A, B), never by an id the server made: the list of steps is
// the trace, and it replays without the generator (operation traces, as in the random sync tests).

import { randomBytes, randomUUID } from "node:crypto";
import { expect } from "vitest";
import { Hono } from "hono";
import { mediaRefs } from "@onden/markdown";
import { apiOnError } from "../../httpError.js";
import { q } from "../../db.js";
import backupRouter from "../../routes/backup.js";
import mediaRouter from "../../routes/media.js";
import nodesRouter from "../../routes/nodes.js";
import { awaitMediaRemovals } from "../../services/media.js";
import { mediaFiles } from "../../services/mediaFiles.js";
import { collectOrphanBlobs } from "../../services/maintenance/prune.js";
import type { ActorCtx } from "../../types.js";
import { persistActor } from "./persistActor.js";
import { makeSpace } from "./spaceFixtures.js";
import { seedQ } from "./seedQ.js";
import { applyAndWait } from "./restoreJob.js";

export type Person = "owner" | "alice" | "bob";
export const PEOPLE: readonly Person[] = ["owner", "alice", "bob"];
type SpaceName = "A" | "B";
const MEMBERS: Record<SpaceName, readonly Person[]> = { A: ["owner", "alice"], B: ["owner", "bob"] };

export type Step =
  | { op: "upload"; who: Person; file: string }
  | { op: "create"; who: Person; note: string; space: SpaceName; files: string[] }
  /** The note's text is saved naming exactly `files`: a picture swapped, added or taken out (another note's file is an address someone pasted). */
  | { op: "save"; who: Person; note: string; files: string[] }
  | { op: "cover"; who: Person; note: string; file: string | null }
  | { op: "trash" | "undelete"; who: Person; note: string }
  | { op: "purge"; note: string }
  /** History's "restore this version" of an earlier saved text: the `back`-th from the newest. */
  | { op: "version"; who: Person; note: string; back: number }
  | { op: "gc" }
  | { op: "backup" }
  | { op: "restoreBackup" };

type FileModel = { bytes: Buffer; uploader: Person; present: boolean; owner: string | null; released: boolean; named: boolean };
type NoteModel = {
  id: string; space: SpaceName | string; members: readonly Person[]; deleted: boolean; purged: boolean; order: number;
  files: string[]; texts: string[][]; cover: string | null;
};

export type Model = { files: Map<string, FileModel>; notes: Map<string, NoteModel> };

export type AttachmentWorld = {
  ws: string; people: Record<Person, ActorCtx>; spaces: Record<SpaceName, string>; model: Model;
  /** The file name each model name stands for (the server's), and the zip of the last backup. */
  names: Map<string, string>; backup: { zip: Buffer; files: ReadonlySet<string> } | null; restores: number; order: number;
  /** Also ask what the product does not do today (pinned by a test of its own): a file no note ever named is cleaned up. */
  strict: boolean;
};

const server = new Hono<{ Variables: { actor: ActorCtx | null } }>();
let current: ActorCtx | null = null;
server.onError(apiOnError);
server.use("*", async (c, next) => { c.set("actor", current); await next(); });
server.route("/api/media", mediaRouter);
server.route("/api/nodes", nodesRouter);
server.route("/api/backup", backupRouter);

export async function call(actor: ActorCtx | null, method: string, path: string, body?: unknown): Promise<Response> {
  current = actor;
  return server.request(path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function ok(actor: ActorCtx, method: string, path: string, body?: unknown): Promise<any> {
  const res = await call(actor, method, path, body);
  const text = await res.text();
  if (res.status >= 300) throw new Error(`${method} ${path} → ${res.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

export async function newWorld(setWorkspace: (ws: string) => void, strict: boolean): Promise<AttachmentWorld> {
  const ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Attachments', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
  setWorkspace(ws);
  const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
  const alice = await persistActor(ws, { id: "", name: "Alice", role: "editor", type: "human" });
  const bob = await persistActor(ws, { id: "", name: "Bob", role: "editor", type: "human" });
  const people = { owner, alice, bob };
  const members = (s: SpaceName) => MEMBERS[s].map((p) => ({ id: people[p].id, permission: "edit" as const }));
  const spaces = { A: await makeSpace(ws, "A", members("A")), B: await makeSpace(ws, "B", members("B")) };
  return { ws, people, spaces, model: { files: new Map(), notes: new Map() }, names: new Map(), backup: null, restores: 0, order: 0, strict };
}

export async function dropWorld(world: AttachmentWorld): Promise<void> {
  for (const file of world.names.values()) await mediaFiles().remove(file);
  await q(`DELETE FROM outbox WHERE workspace_id = $1`, [world.ws]);
  await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [world.ws]);
}

const fileNameOf = (world: AttachmentWorld, file: string): string => world.names.get(file)!;
const modelName = (world: AttachmentWorld, filename: string): string => {
  for (const [name, stored] of world.names) if (stored === filename) return name;
  throw new Error(`a file the test never uploaded: ${filename}`);
};
const textOf = (world: AttachmentWorld, files: readonly string[], round: number): string =>
  [`text ${round}`, ...files.map((f) => `[doc](/api/media/${fileNameOf(world, f)})`)].join("\n\n");

/** The note's text is saved naming `files`: it claims the files nobody owns yet (services/mediaOwners.ts claimUploadedMedia). */
function saved(world: AttachmentWorld, name: string, files: readonly string[]): void {
  for (const f of files) {
    const file = world.model.files.get(f)!;
    file.named = true;
    if (file.present && file.owner === null && !file.released) file.owner = name;
  }
}

const living = (model: Model) => [...model.notes].filter(([, n]) => !n.purged);
/** Whether `note` names `file` at all: now, on its cover, or in an earlier saved text. */
const everNames = (note: NoteModel, file: string) => note.cover === file || note.texts.some((t) => t.includes(file));
const namesNow = (note: NoteModel, file: string) => note.cover === file || note.files.includes(file);

function purgeInModel(model: Model, name: string): void {
  const note = model.notes.get(name)!;
  note.purged = true;
  for (const [f, file] of model.files) {
    if (!file.present) continue;
    const owned = file.owner === name;
    if (!owned && !everNames(note, f)) continue;
    const kept = living(model).some(([, other]) => everNames(other, f));
    if (!kept) { file.present = false; file.owner = null; continue; }
    if (!owned) continue;
    const heirs = living(model).filter(([, other]) => other.space === note.space && namesNow(other, f)).sort((a, b) => a[1].order - b[1].order);
    file.owner = heirs[0]?.[0] ?? null;
    if (!heirs[0]) file.released = true;
  }
}

/** The text of every saved version of every note that is not deleted, as History reads it back: what a clean-up must leave alone. */
async function versionTexts(world: AttachmentWorld): Promise<Record<string, string[]>> {
  const texts: Record<string, string[]> = {};
  for (const [name, note] of world.model.notes) {
    if (note.purged || note.deleted) continue;
    const rows = await ok(world.people.owner, "GET", `/api/nodes/${note.id}/versions?raw=1`) as Array<{ markdown: string | null }>;
    texts[name] = rows.map((r) => r.markdown ?? "(gone)").sort();
  }
  return texts;
}

/** Do `step`; false when it does not apply to the world as it is (its note or file is not there), which a replay must find too. */
export async function takeStep(world: AttachmentWorld, step: Step): Promise<boolean> {
  const { model, people } = world;
  switch (step.op) {
    case "upload": {
      const bytes = Buffer.concat([Buffer.from("%PDF-1.4 "), randomBytes(12)]);
      const form = new FormData();
      form.append("file", new File([new Uint8Array(bytes)], "a.pdf", { type: "application/pdf" }));
      current = people[step.who];
      const res = await server.request("/api/media", { method: "POST", body: form });
      expect(res.status, await res.clone().text()).toBe(200);
      const filename = mediaRefs(((await res.json()) as { url: string }).url)[0]!;
      world.names.set(step.file, filename);
      model.files.set(step.file, { bytes, uploader: step.who, present: true, owner: null, released: false, named: false });
      return true;
    }
    case "create": {
      if (step.files.some((f) => !model.files.has(f))) return false;
      const order = world.order++;
      const made = await ok(people[step.who], "POST", "/api/nodes", { title: `${step.note} ${randomUUID().slice(0, 6)}`, space_id: world.spaces[step.space], markdown: textOf(world, step.files, order) }) as { id: string };
      model.notes.set(step.note, { id: made.id, space: step.space, members: MEMBERS[step.space], deleted: false, purged: false, order, files: step.files, texts: [step.files], cover: null });
      saved(world, step.note, step.files);
      return true;
    }
    case "save": {
      const note = model.notes.get(step.note);
      if (!note || note.purged || note.deleted || !note.members.includes(step.who) || step.files.some((f) => !model.files.has(f))) return false;
      await ok(people[step.who], "PATCH", `/api/nodes/${note.id}`, { markdown: textOf(world, step.files, world.order++) });
      note.files = step.files;
      note.texts.push(step.files);
      saved(world, step.note, step.files);
      return true;
    }
    case "cover": {
      const note = model.notes.get(step.note);
      if (!note || note.purged || note.deleted || !note.members.includes(step.who) || (step.file !== null && !model.files.has(step.file)) || (step.file === null && note.cover === null)) return false;
      if (step.file === null) await ok(people[step.who], "DELETE", `/api/nodes/${note.id}/attributes/cover`);
      else await ok(people[step.who], "PUT", `/api/nodes/${note.id}/attributes/cover`, { value: `/api/media/${fileNameOf(world, step.file)}` });
      note.cover = step.file;
      if (step.file !== null) saved(world, step.note, [step.file]);
      return true;
    }
    case "trash": case "undelete": {
      const note = model.notes.get(step.note);
      if (!note || note.purged || note.deleted !== (step.op === "undelete") || !note.members.includes(step.who)) return false;
      if (step.op === "trash") await ok(people[step.who], "DELETE", `/api/nodes/${note.id}`);
      else await ok(people[step.who], "POST", `/api/nodes/${note.id}/undelete`);
      note.deleted = step.op === "trash";
      return true;
    }
    case "purge": {
      const note = model.notes.get(step.note);
      if (!note || note.purged || !note.deleted) return false;
      const preview = await ok(people.owner, "GET", `/api/nodes/${note.id}/purge-preview`) as { ids: string[] };
      await ok(people.owner, "POST", `/api/nodes/${note.id}/purge`, { expected_ids: preview.ids });
      purgeInModel(model, step.note);
      return true;
    }
    case "version": {
      const note = model.notes.get(step.note);
      if (!note || note.purged || note.deleted || !note.members.includes(step.who)) return false;
      // Every save, unmerged (?raw=1): the grouped list often has one row for a short run's saves.
      const rows = await ok(people[step.who], "GET", `/api/nodes/${note.id}/versions?raw=1`) as Array<{ id: string; markdown: string | null }>;
      const row = rows[step.back % Math.max(rows.length, 1)];
      if (!row) return false;
      await ok(people[step.who], "POST", `/api/nodes/${note.id}/versions/${row.id}/restore`);
      const now = await ok(people[step.who], "GET", `/api/nodes/${note.id}`) as { markdown: string };
      expect(mediaRefs(now.markdown), "the restored version names what that save named").toEqual(mediaRefs(row.markdown ?? ""));
      note.files = mediaRefs(now.markdown).map((f) => modelName(world, f));
      note.texts.push(note.files);
      saved(world, step.note, note.files);
      return true;
    }
    case "gc": {
      const before = await versionTexts(world);
      await seedQ(`UPDATE blobs SET created_at = now() - interval '30 days'`);
      await collectOrphanBlobs();
      await mediaFiles().sweepIncomplete();
      expect(await versionTexts(world), "the clean-up changed what the saved versions read back").toEqual(before);
      return true;
    }
    case "backup": {
      current = people.owner;
      const res = await server.request("/api/backup/full.zip");
      expect(res.status).toBe(200);
      // What the backup can bring back: the files its maker may read when it is made. A file the owner may not open (another person's upload that no note of a
      // space they read owns) is left out on purpose, by the rule GET /api/media applies (services/exportZip.ts copyMedia): carrying it would hand it to whoever
      // restores. (That the backup does not say so is pinned by a test of its own.)
      world.backup = { zip: Buffer.from(await res.arrayBuffer()), files: new Set([...model.files.keys()].filter((name) => mayRead(model, name, "owner") === 200)) };
      return true;
    }
    case "restoreBackup": {
      if (!world.backup) return false;
      await restore(world, world.backup);
      return true;
    }
  }
}

/** Restore `zip` into a new space of the owner and Alice. What it brings back is read from the database (ids, texts and saved versions of the new notes); the
 *  files are judged by the model: what the new notes name now must be stored again, byte for byte, and what the restore wrote belongs to the owner who restored it
 *  and to the first restored note that names it. */
async function restore(world: AttachmentWorld, { zip, files: inBackup }: NonNullable<AttachmentWorld["backup"]>): Promise<void> {
  const { model, people } = world;
  const before = new Set((await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1`, [world.ws])).rows.map((r) => r.id));
  const label = `R${world.restores++}`;
  const members: Person[] = ["owner", "alice"];
  const space = await makeSpace(world.ws, label, members.map((p) => ({ id: people[p].id, permission: "edit" as const })));
  current = people.owner;
  const up = await server.request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
  expect(up.status, await up.clone().text()).toBe(200);
  const res = await applyAndWait(server, ((await up.json()) as { upload_id: string }).upload_id, space, "empty");
  expect(res.status, await res.clone().text()).toBe(200);
  const made = (await q<{ id: string; title: string; markdown: string | null; deleted: boolean; space_id: string }>(
    `SELECT id::text, title, markdown, deleted_at IS NOT NULL AS deleted, space_id::text FROM content_nodes
      WHERE workspace_id = $1 AND node_type = 'content' AND space_id = $2 ORDER BY created_at, id`, [world.ws, space])).rows.filter((r) => !before.has(r.id));
  const fresh: string[] = [];
  for (const row of made) {
    const name = `${label}.${row.title.split(" ")[0]}.${fresh.length}`;
    const files = mediaRefs(row.markdown ?? "").map((f) => modelName(world, f));
    const cover = (await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = 'cover'`, [row.id])).rows[0]?.value;
    const versions = (await q<{ content: string }>(
      `SELECT b.content FROM note_versions v JOIN blobs b ON b.hash = v.content_hash WHERE v.note_id = $1
       UNION SELECT b.content FROM domain_events e JOIN blobs b ON b.hash = e.payload->>'body_hash' WHERE e.target_id = $1::text`, [row.id])).rows;
    model.notes.set(name, {
      id: row.id, space: space, members, deleted: row.deleted, purged: false, order: world.order++, files,
      texts: [files, ...versions.map((v) => mediaRefs(v.content).map((f) => modelName(world, f)))],
      cover: cover ? modelName(world, mediaRefs(cover)[0]!) : null,
    });
    fresh.push(name);
  }
  // A file a restore writes gets a record of the restorer's, claimed by a restored note that names it.
  for (const [f, file] of model.files) {
    const namers = fresh.filter((n) => namesNow(model.notes.get(n)!, f));
    if (file.present) { if (file.owner === null && !file.released && namers.length) file.owner = await ownerOf(world, f, namers); continue; }
    if (!namers.length || !inBackup.has(f)) continue;
    expect(await mediaFiles().info(fileNameOf(world, f)), `${f}: the backup holds it and a restored note names it, but the restore did not write it`).not.toBeNull();
    Object.assign(file, { present: true, uploader: "owner", released: false, named: true, owner: await ownerOf(world, f, namers) });
  }
}

/** The restored note the file's record names: which of the notes of one restore claims first is the restore's order, so any of them is right. */
async function ownerOf(world: AttachmentWorld, f: string, namers: readonly string[]): Promise<string> {
  // The latest claim is the owner (services/mediaOwners.ts); no product reader answers for a note id.
  const id = (await q<{ node_id: string }>(`SELECT node_id::text FROM media_claims WHERE workspace_id = $1 AND filename = $2 ORDER BY claim_order DESC LIMIT 1`, [world.ws, fileNameOf(world, f)])).rows[0]?.node_id;
  const owner = namers.find((n) => world.model.notes.get(n)!.id === id);
  expect(owner, `${f}: after a restore its record is owned by ${id ?? "nobody"}, not by a restored note that names it`).toBeDefined();
  return owner!;
}

/** The status `who` (null: a visitor) must be told for the file. */
function mayRead(model: Model, f: string, who: Person | null): number {
  const file = model.files.get(f)!;
  if (!file.present || who === null) return 404;
  if (who === file.uploader) return 200;
  return file.owner !== null && model.notes.get(file.owner)!.members.includes(who) ? 200 : 404;
}

/** Every file, against the model: stored byte for byte exactly when it should be, and fetched by exactly those who may. */
export async function checkAttachments(world: AttachmentWorld, after: string): Promise<void> {
  await awaitMediaRemovals(); // the bytes go after the commit, not waited for by the answer
  const wrong: string[] = [];
  for (const [f, file] of world.model.files) {
    const stored = await mediaFiles().read(fileNameOf(world, f));
    if (file.present && !stored) wrong.push(`${f} is gone though a note still uses it (or nobody deleted it)`);
    else if (file.present && !stored!.equals(file.bytes)) wrong.push(`${f} has other bytes`);
    else if (!file.present && stored) wrong.push(`${f} is still stored though nothing uses it`);
    for (const who of [...PEOPLE, null]) {
      const want = mayRead(world.model, f, who);
      const got = (await call(who && world.people[who], "GET", `/api/media/${fileNameOf(world, f)}`)).status;
      if (got !== want) wrong.push(`${who ?? "a visitor"} is told ${got} for ${f}, not ${want}`);
    }
  }
  expect(wrong, `after ${after}: ${wrong.join("; ")}`).toEqual([]);
}

/** Delete every note for good: after it, no file any note ever named is stored, and no record of one is left. A file uploaded and never saved into a note stays,
 *  its uploader's alone (pinned apart in the test). */
export async function purgeEverything(world: AttachmentWorld, step: (s: Step) => Promise<void>): Promise<void> {
  for (const [name, note] of [...world.model.notes]) {
    if (note.purged) continue;
    if (!note.deleted) await step({ op: "trash", who: "owner", note: name });
    await step({ op: "purge", note: name });
  }
  const left = (await q<{ filename: string }>(`SELECT filename FROM media_files WHERE workspace_id = $1`, [world.ws])).rows.map((r) => modelName(world, r.filename)).sort();
  const neverNamed = [...world.model.files].filter(([, f]) => !f.named).map(([name]) => name).sort();
  expect(left, "records left after every note was deleted for good").toEqual(world.strict ? [] : neverNamed);
}
