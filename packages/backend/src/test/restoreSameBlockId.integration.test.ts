// A workspace holds one paragraph anchor of an id. A backup or a folder can bring an id twice (`^eapply` typed in two
// notes), or one a note here already has; the later paragraph gets another id and keeps it, and what named it follows.
// SAFETY: only runs against a *_test database; skips otherwise.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";

let current = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => current }));
import { apiOnError } from "../httpError.js";
import backupRouter from "../routes/backup.js";
import nodesRouter from "../routes/nodes.js";
import { openBackupUpload, type BackupReader } from "../services/backupFile.js";
import { withFreeBlockIds } from "../services/backupBlockIds.js";
import { applyRestore, previewBackupRestore, RestoreAbandoned } from "../services/backupRestore.js";
import { repairBlockMarkers } from "../services/blockMarkerRepair.js";
import { ensureBlockAnchor } from "../services/blockAnchors/index.js";
import { importObsidian } from "../modules/importers/obsidian/import.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import type { ActorCtx } from "../types.js";
import type { RestoreJob } from "@onden/contract";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace, publishDefaultSpace } from "./helpers/spaceFixtures.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { waitForJob } from "./helpers/restoreJob.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";

registerShippedModules();

function app(actor: ActorCtx) {
  const hono = new Hono<{ Variables: { actor: ActorCtx } }>();
  hono.onError(apiOnError);
  hono.use("*", async (c, next) => { c.set("actor", actor); await next(); });
  hono.route("/api/backup", backupRouter);
  hono.route("/api/nodes", nodesRouter);
  return hono;
}

type Place = { ws: string; owner: ActorCtx; personal: string };
async function newWorkspace(): Promise<Place> {
  const ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Ids', $1) RETURNING id::text`, [`same-id-${randomUUID()}`])).rows[0]!.id;
  await publishDefaultSpace(ws);
  current = ws;
  const owner = await persistActor(ws, { id: "", name: "Owner", type: "human", role: "editor" });
  await setWorkspaceOwner(ws, owner.id);
  const personal = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE owner_actor_id = $1 AND kind = 'personal'`, [owner.id])).rows[0]!.id;
  return { ws, owner, personal };
}
async function note(place: Place, title: string, markdown: string, spaceId = place.personal): Promise<string> {
  current = place.ws;
  const res = await app(place.owner).request("/api/nodes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, markdown, space_id: spaceId }) });
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
async function download(place: Place): Promise<Buffer> {
  current = place.ws;
  return Buffer.from(await (await app(place.owner).request("/api/backup/full.zip")).arrayBuffer());
}
async function upload(place: Place, zip: Buffer): Promise<string> {
  current = place.ws;
  const res = await app(place.owner).request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as { upload_id: string }).upload_id;
}
async function restore(place: Place, zip: Buffer, mode: "workspace" | "empty" | "merge", space = place.personal): Promise<void> {
  const id = await upload(place, zip);
  const hono = app(place.owner);
  const started = await hono.request(`/api/backup/restore/${id}/apply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ space_id: space, mode }) });
  expect([200, 202], await started.clone().text()).toContain(started.status);
  const job = await waitForJob(hono, ((await started.json()) as { job: RestoreJob }).job);
  expect(job.status, job.error ?? "").toBe("done");
}

/** A live note of the space whose title starts with `title`: its text, and each paragraph anchor with the words it stands on. */
async function read(place: Place, title: string, space = place.personal) {
  const rows = (await q<{ id: string; markdown: string }>(
    `SELECT id::text, markdown FROM content_nodes WHERE workspace_id = $1 AND space_id = $2 AND title LIKE $3 AND deleted_at IS NULL AND NOT hidden`, [place.ws, space, `${title}%`])).rows;
  expect(rows).toHaveLength(1);
  const { id, markdown } = rows[0]!;
  const anchors = (await q<{ anchor_id: string; from_utf16: number; to_utf16: number }>(
    `SELECT anchor_id, from_utf16, to_utf16 FROM block_anchors WHERE workspace_id = $1 AND note_id = $2 AND status = 'valid' ORDER BY from_utf16`, [place.ws, id])).rows;
  return { id, markdown, anchors: anchors.map((a) => ({ id: a.anchor_id, text: markdown.slice(a.from_utf16, a.to_utf16).trim() })) };
}
const idOn = (n: { anchors: Array<{ id: string; text: string }> }, words: string) => {
  const hit = n.anchors.filter((a) => a.text.includes(words));
  expect(hit, `one anchor on ${words}`).toHaveLength(1);
  return hit[0]!.id;
};

describe.skipIf(!isTestDatabase())("the same paragraph id twice", () => {
  let source: Place;
  let typed: Buffer;

  beforeAll(async () => {
    source = await newWorkspace();
    await note(source, "One", "first words ^eapply\n");
    await note(source, "Two", "second words ^eapply\n\nsee [[#^eapply]]\n");
    await note(source, "Three", "third words ^eapply\n");
    await note(source, "Index", "[[One#^eapply]] [[Two#^eapply]] [[Three#^eapply|3]] `[[Two#^eapply]]`\n");
    typed = await download(source);
  });

  async function expectAllThree(place: Place, space = place.personal) {
    const [one, two, three, index] = await Promise.all(["One", "Two", "Three", "Index"].map((t) => read(place, t, space)));
    const ids = [idOn(one!, "first words"), idOn(two!, "second words"), idOn(three!, "third words")];
    expect(new Set(ids).size).toBe(3);
    // The restore turns the old links into part links bound to the renamed anchors; one in code stays.
    expect(two!.markdown).toContain("see [[/second words]]");
    expect(index!.markdown.trim()).toBe("[[One/first words]] [[Two/second words]] [[Three/third words|3]] `[[Two#^eapply]]`");
    expect((await binding(index!.id)).sort()).toEqual([...ids].sort());
  }

  it("moving to another workspace keeps all three paragraphs, and the links follow", async () => {
    const target = await newWorkspace();
    await restore(target, typed, "workspace");
    await expectAllThree(target);
  });

  it("a restore that failed half way and runs again keeps them too", async () => {
    const target = await newWorkspace();
    const space = await makeSpace(target.ws, `again ${randomUUID().slice(0, 6)}`, [{ id: target.owner.id, permission: "edit" }]);
    const failed = await upload(target, typed);
    const reader = await openBackupUpload(target.owner.id, failed);
    try {
      await expect(applyRestore(target.owner, target.ws, reader, "empty", space, failed, async (p) => {
        if (p.phase === "links") throw new Error("process died");
      }, null)).rejects.toBeInstanceOf(RestoreAbandoned);
    } finally { reader.close(); }
    await restore(target, typed, "empty", space);
    await expectAllThree(target, space);
  });

  it("moving two task lines typed with the same id gives each its task and its own paragraph", async () => {
    const from = await newWorkspace();
    for (const title of ["Mon", "Tue"]) await note(from, title, `- [ ] ${title} chore {task} ^todo\n`);
    const target = await newWorkspace();
    await restore(target, await download(from), "workspace");
    const ids: string[] = [];
    for (const title of ["Mon", "Tue"]) {
      const moved = await read(target, title);
      expect(await tasksOf(moved.id), `${title}: one task`).toBe(1);
      ids.push(idOn(moved, `${title} chore`));
    }
    expect(new Set(ids).size).toBe(2);
  });

  // Review progress is on the move's extras, and a moving workspace holds a backup's ids only if its own sample notes do:
  // what the restore reads is checked directly.
  it("a renamed id is renamed in the anchors, the link bindings, the task line and the review progress alike", async () => {
    const place = await newWorkspace();
    const holder = await note(place, "Holder", "held words\n");
    await withEventTransaction(place.ws, async () => { await ensureBlockAnchor(place.ws, holder, "held words\n", 0, { actor: place.owner }); });
    const taken = (await read(place, "Holder")).anchors[0]!.id;
    const notes: Record<string, object> = {
      a: { title: "A", parent_id: null, markdown: `[[#^${taken}]] line`, anchors: [{ id: taken, from: 0, to: `[[#^${taken}]] line`.length }], link_bindings: [{ text: "A/line", anchor: taken }] },
      t: { title: "T", parent_id: "a", markdown: "", task: { line_ref: taken } },
    };
    const reader = await withFreeBlockIds(place.ws, {
      noteIds: ["a", "t"], readNote: async (id: string) => notes[id],
      extras: { blockReview: [{ node_id: "a", block_ref: taken }] },
    } as unknown as BackupReader, () => ({ as: "new" }));
    const a = await reader.readNote("a");
    const next = a.anchors![0]!.id;
    expect(next).not.toBe(taken);
    expect(a.markdown).toBe(`[[#^${next}]] line`);
    expect(a.anchors![0]!.to).toBe(a.markdown.length);
    expect(a.link_bindings).toEqual([{ text: "A/line", anchor: next }]);
    expect((await reader.readNote("t")).task).toEqual({ line_ref: next });
    expect(reader.extras!.blockReview[0]!.block_ref).toBe(next);
  });

  // The id is an anchor in One and only typed in Two, which also links to One's paragraph by its words.
  it("a binding to another note's paragraph stays on it, though the linking note types the same id", async () => {
    const place = await newWorkspace();
    const notes: Record<string, object> = {
      one: { title: "One", parent_id: null, markdown: "first words", anchors: [{ id: "eapply", from: 0, to: 11 }] },
      two: { title: "Two", parent_id: null, markdown: "second words ^eapply\n\n[[One/first words]]", link_bindings: [{ text: "One/first words", anchor: "eapply" }] },
    };
    const reader = await withFreeBlockIds(place.ws, {
      noteIds: ["one", "two"], readNote: async (id: string) => notes[id],
    } as unknown as BackupReader, () => ({ as: "new" }));
    const [one, two] = [await reader.readNote("one"), await reader.readNote("two")];
    expect(two.markdown).not.toContain("^eapply"); // Two's own mark did give way
    expect(two.link_bindings).toEqual([{ text: "One/first words", anchor: one.anchors![0]!.id }]);
  });

  // Anchors with their own ids, a task line, a part link bound to a paragraph: restored beside the originals, or
  // merged into a workspace that already has those ids, every copy keeps them under new ids.
  async function anchored(): Promise<{ place: Place; zip: Buffer; paragraph: string; line: string }> {
    const place = await newWorkspace();
    const target = await note(place, "Target", "a paragraph\n\n- [ ] a chore {task}\n");
    const body = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [target])).rows[0]!.markdown;
    const paragraph = await withEventTransaction(place.ws, async () => (await ensureBlockAnchor(place.ws, target, body, 0, { actor: place.owner }))!);
    const line = idOn(await read(place, "Target"), "a chore");
    const citing = await note(place, "Citing", "see [[Target/a paragraph]]\n");
    await seedQ(`INSERT INTO block_link_bindings (workspace_id, note_id, link_text, anchor_id) VALUES ($1, $2, 'Target/a paragraph', $3)`, [place.ws, citing, paragraph]);
    return { place, zip: await download(place), paragraph, line };
  }
  const binding = async (noteId: string) => (await q<{ anchor_id: string }>(`SELECT anchor_id FROM block_link_bindings WHERE note_id = $1`, [noteId])).rows.map((r) => r.anchor_id);
  const tasksOf = async (noteId: string) => (await q(`SELECT 1 FROM block_nodes b JOIN content_nodes t ON t.id = b.task_id WHERE b.note_id = $1 AND t.deleted_at IS NULL`, [noteId])).rowCount;

  async function expectRenamed(place: Place, space: string, was: { paragraph: string; line: string }) {
    const target = await read(place, "Target", space);
    const citing = await read(place, "Citing", space);
    const paragraph = idOn(target, "a paragraph");
    expect(paragraph).not.toBe(was.paragraph);
    expect(idOn(target, "a chore")).not.toBe(was.line);
    expect(await binding(citing.id)).toEqual([paragraph]);
    expect(await tasksOf(target.id)).toBe(1);
  }

  it("restored beside the originals, the new notes keep their paragraphs under new ids", async () => {
    const made = await anchored();
    const space = await makeSpace(made.place.ws, `beside ${randomUUID().slice(0, 6)}`, [{ id: made.place.owner.id, permission: "edit" }]);
    await restore(made.place, made.zip, "empty", space);
    await expectRenamed(made.place, space, made);
    expect(idOn(await read(made.place, "Target"), "a paragraph")).toBe(made.paragraph);
  });

  it("merged into a workspace that already has the ids, the incoming notes get new ones", async () => {
    const made = await anchored();
    const other = await newWorkspace();
    const holder = await note(other, "Holder", "held words\n\nheld too\n");
    await seedQ(`INSERT INTO block_anchors (workspace_id, anchor_id, note_id, from_utf16, to_utf16, at_body_hash, quote, quote_prefix, quote_suffix)
      SELECT $1, x.id, n.id, x.f, x.t, encode(sha256(convert_to(n.markdown, 'UTF8')), 'hex'), substr(n.markdown, x.f + 1, x.t - x.f), '', ''
        FROM content_nodes n, (VALUES ($3::text, 0, 10), ($4::text, 12, 20)) AS x(id, f, t) WHERE n.id = $2`, [other.ws, holder, made.paragraph, made.line]);
    await restore(other, made.zip, "merge");
    await expectRenamed(other, other.personal, made);
    expect(idOn(await read(other, "Holder"), "held words")).toBe(made.paragraph);
  });

  /** A workspace of its own where another note already holds paragraph id `id`. */
  async function holding(id: string): Promise<Place> {
    const place = await newWorkspace();
    const holder = await note(place, "Holder", "held words\n");
    await seedQ(`INSERT INTO block_anchors (workspace_id, anchor_id, note_id, from_utf16, to_utf16, at_body_hash, quote, quote_prefix, quote_suffix)
      SELECT $1, $3, n.id, 0, 10, encode(sha256(convert_to(n.markdown, 'UTF8')), 'hex'), substr(n.markdown, 1, 10), '', '' FROM content_nodes n WHERE n.id = $2`, [place.ws, holder, id]);
    return place;
  }
  const titles = async (place: Place) => (await q<{ title: string }>(
    `SELECT title FROM content_nodes WHERE workspace_id = $1 AND space_id = $2 AND deleted_at IS NULL AND NOT hidden ORDER BY title`, [place.ws, place.personal])).rows.map((r) => r.title.replace(/（.*/, " copy"));
  const rewrite = (id: string, markdown: string) => seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [id, markdown]);

  for (const citingToo of [false, true]) {
    it(`merging a note back beside a changed one leaves ${citingToo ? "a citing copy" : "a citing note"} on the original`, async () => {
      const place = await newWorkspace();
      const target = await note(place, "Target", "a paragraph\n");
      const x = await withEventTransaction(place.ws, async () => (await ensureBlockAnchor(place.ws, target, "a paragraph\n", 0, { actor: place.owner }))!);
      const citing = await note(place, "Citing", `[[Target#^${x}]] see [[Target/a paragraph]]\n`);
      await seedQ(`INSERT INTO block_link_bindings (workspace_id, note_id, link_text, anchor_id) VALUES ($1, $2, 'Target/a paragraph', $3)`, [place.ws, citing, x]);
      const zip = await download(place);
      await rewrite(target, `a paragraph changed ^${x}\n`);
      // Citing: deleted for good (it comes back as itself), or changed too (it comes back as a copy)
      if (citingToo) await rewrite(citing, "changed\n");
      else await seedQ(`DELETE FROM content_nodes WHERE id = $1`, [citing]);
      await restore(place, zip, "merge");
      const came = await read(place, citingToo ? "Citing（" : "Citing");
      expect(idOn(await read(place, "Target（"), "a paragraph")).not.toBe(x);
      expect(came.markdown).toContain("[[Target/a paragraph]] see [[Target/a paragraph]]");
      expect(await binding(came.id)).toEqual([x]);
    });
  }

  it("merging the same backup twice adds nothing the second time", async () => {
    const from = await newWorkspace();
    await note(from, "One", "first words ^eapply\n");
    await note(from, "Index", "[[One#^eapply]]\n");
    const zip = await download(from);
    // a backup from another computer: its ids are free here
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1 AND NOT hidden AND node_type = 'content'`, [from.ws]);
    const target = await holding("eapply");
    await restore(target, zip, "merge");
    const first = await titles(target);
    await restore(target, zip, "merge");
    expect(await titles(target)).toEqual(first);
  });

  it("links by slug, alias and id follow the renamed paragraph too", async () => {
    const from = await newWorkspace();
    const two = await note(from, "Two Words", "---\naliases: [deux]\n---\nsecond words ^eapply\n");
    await note(from, "Index", `[[two-words#^eapply]] [[deux#^eapply]] [[onden://node/${two}#^eapply]] [t](onden://node/${two}#^eapply) \`[t](onden://node/${two}#^eapply)\`\n`);
    const target = await holding("eapply");
    await restore(target, await download(from), "merge");
    const came = await read(target, "Two Words");
    const next = idOn(came, "second words");
    expect(next).not.toBe("eapply");
    const id = came.id;
    expect((await read(target, "Index")).markdown.trim()).toBe(
      `[[two-words/second words]] [[deux/second words]] [[onden://node/${id}/second words]] [t](onden://node/${id}#^${next}) \`[t](onden://node/${id}#^eapply)\``);
  });

  it("a folder whose files share an id keeps every paragraph, and importing it again changes nothing", async () => {
    const target = await newWorkspace();
    const files = [
      { path: "v/One.md", content: "first words ^eapply\n" },
      { path: "v/Two.md", content: "second words ^eapply\n\nsee [[#^eapply]]\n" },
      { path: "v/Index.md", content: "[[One#^eapply]] [[Two#^eapply]]\n" },
    ];
    const source = { id: randomUUID(), name: "vault" };
    const run = () => importObsidian(target.owner, async () => ({ files, source, upsert: true }));
    await run();
    const check = async () => {
      const [one, two, index] = await Promise.all(["One", "Two", "Index"].map((t) => read(target, t)));
      const ids = [idOn(one!, "first words"), idOn(two!, "second words")];
      expect(ids[1]).not.toBe(ids[0]);
      expect(two!.markdown).toContain("see [[/second words]]");
      expect(index!.markdown.trim()).toBe("[[One/first words]] [[Two/second words]]");
      return ids;
    };
    const first = await check();
    expect(await run()).toMatchObject({ imported: 0, updated: 0, unchanged: 3 });
    expect(await check()).toEqual(first);
  });
  it("a folder sent as several requests: a link whose paragraph comes later is converted by the last pass and counted there only", async () => {
    const target = await newWorkspace();
    const source = { id: randomUUID(), name: "vault" };
    type Files = Array<{ path: string; content: string }>;
    const send = async (files: Files, extra: { relations_later?: boolean; relations_only?: boolean } = {}) =>
      (await importObsidian(target.owner, async () => ({ files, source, upsert: true, ...extra }))) as { paragraph_links_unmatched?: number; relations_pending?: string[]; updated?: number; unchanged?: number };
    const index = { path: "v/Index.md", content: "[[Far#^zz9]] [[Nowhere#^nn1]]\n" };
    const far = { path: "v/Far.md", content: "far words ^zz9\n" };
    const first = await send([index], { relations_later: true });
    expect(first.paragraph_links_unmatched).toBe(0);
    expect(first.relations_pending).toEqual(["v/Index.md"]);
    await send([far], { relations_later: true });
    const last = await send([index], { relations_only: true });
    expect(last.paragraph_links_unmatched).toBe(1);
    expect((await read(target, "Index")).markdown.trim()).toBe("[[Far/far words]] [[Nowhere#^nn1]]");
    // the file again is unchanged: the last pass moved the import's baseline to the converted note
    expect(await send([index, far])).toMatchObject({ updated: 0, unchanged: 2 });
  });
  type Answer = { relations_pending?: string[]; paragraph_links_unmatched?: number; conflicts?: Array<{ reason: string }>; updated?: number; unchanged?: number };
  const vault = (target: Place) => {
    const source = { id: randomUUID(), name: "vault" };
    return async (files: Array<{ path: string; content: string }>, extra: { relations_later?: boolean; relations_only?: boolean } = {}) =>
      (await importObsidian(target.owner, async () => ({ files, source, upsert: true, ...extra }))) as Answer;
  };
  const index = { path: "v/Index.md", content: "[[Far#^zz9]] [[Nowhere#^nn1]]\n" };
  const far = { path: "v/Far.md", content: "far words ^zz9\n" };

  it("words typed into a note between two batches of a folder stay when the folder is imported again", async () => {
    const target = await newWorkspace();
    const send = vault(target);
    await send([index], { relations_later: true });
    const { id, markdown } = await read(target, "Index");
    const res = await app(target.owner).request(`/api/nodes/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ markdown: `${markdown}my own words\n` }) });
    expect(res.status, await res.clone().text()).toBe(200);
    await send([far], { relations_later: true });
    await send([index], { relations_only: true });
    const again = await send([{ ...index, content: `${index.content}a new line in the file\n` }, far]);
    expect(again.conflicts).toEqual([expect.objectContaining({ reason: "local_changes" })]);
    expect((await read(target, "Index")).markdown).toContain("my own words");
  });

  it("a folder imported again after the background pass looked at a half-imported note converts its link and counts the rest", async () => {
    const target = await newWorkspace();
    const send = vault(target);
    await send([index], { relations_later: true });
    await repairBlockMarkers({ workspaceId: target.ws });
    expect((await send([index, far])).paragraph_links_unmatched).toBe(1);
    expect((await read(target, "Index")).markdown.trim()).toBe("[[Far/far words]] [[Nowhere#^nn1]]");
    expect(await send([index, far])).toMatchObject({ updated: 0, unchanged: 2, paragraph_links_unmatched: 1 });
  });

  it("the background pass between two batches does not make the last pass skip a waiting note", async () => {
    const target = await newWorkspace();
    const send = vault(target);
    await send([index], { relations_later: true });
    await repairBlockMarkers({ workspaceId: target.ws });
    await send([far], { relations_later: true });
    expect((await send([index], { relations_only: true })).paragraph_links_unmatched).toBe(1);
    expect((await read(target, "Index")).markdown.trim()).toBe("[[Far/far words]] [[Nowhere#^nn1]]");
    expect(await send([index, far])).toMatchObject({ updated: 0, unchanged: 2 });
  });

  it("a note the background pass rewrote on its own still follows its folder: the last pass counts what stays and a changed file comes in", async () => {
    const target = await newWorkspace();
    const send = vault(target);
    await send([index], { relations_later: true });
    await send([far], { relations_later: true });
    await repairBlockMarkers({ workspaceId: target.ws });
    expect((await send([index], { relations_only: true })).paragraph_links_unmatched).toBe(1);
    expect(await send([index, far])).toMatchObject({ updated: 0, unchanged: 2 });
    const again = await send([{ ...index, content: `${index.content}a new line in the file\n` }, far]);
    expect(again).toMatchObject({ updated: 1, conflicts: [] });
    expect((await read(target, "Index")).markdown).toContain("a new line in the file");
  });

  it("a file put back to an earlier version, after one with no old link, comes in again", async () => {
    const target = await newWorkspace();
    const send = vault(target);
    const first = { ...index, content: "[[Far#^zz9]]\nold line\n" };
    await send([first, far]);
    expect(await send([{ ...index, content: "new text, no link\n" }, far])).toMatchObject({ updated: 1, unchanged: 1 });
    expect(await send([first, far])).toMatchObject({ updated: 1, unchanged: 1, conflicts: [] });
    expect((await read(target, "Index")).markdown).toContain("old line");
    expect(await send([first, far])).toMatchObject({ updated: 0, unchanged: 2 });
  });

  it("a link a batch already counted as unmatched is not counted again by the last pass of a note with a relation to link", async () => {
    const target = await newWorkspace();
    const send = vault(target);
    const words = { path: "v/Far.md", content: "- [ ] ^zz9\n" };
    const related = { path: "v/Index.md", content: "---\nid: 11111111-1111-4111-8111-111111111111\nupdated_at: 2026-01-01 00:00:00\nrelated: \"[[Later]]\"\n---\n[[Far#^zz9]]\n" };
    const first = await send([words, related], { relations_later: true });
    expect(first).toMatchObject({ paragraph_links_unmatched: 1, relations_pending: ["v/Index.md"] });
    expect((await send([related], { relations_only: true })).paragraph_links_unmatched).toBe(0);
  });

  it("the background pass gives the host one step per note, so a waiting request is served between notes", async () => {
    const place = await newWorkspace();
    for (let i = 0; i < 3; i++) {
      const id = await note(place, `Step ${i}`, "words\n");
      await seedQ(`UPDATE content_nodes SET markdown = $2, anchor_form = 0 WHERE id = $1`, [id, `words ^st${i}\n\n[[#^st${i}]]\n`]);
    }
    let steps = 0;
    const report = await repairBlockMarkers({ workspaceId: place.ws, step: (job) => { steps++; return job(); } });
    expect(report.links.linksRewritten).toBe(3);
    expect(steps).toBeGreaterThanOrEqual(6); // three notes, converted and then their links rewritten
  });

  it("merging an old backup into the notes it was taken from reads the backup a fixed number of times per note", async () => {
    const place = await newWorkspace();
    const count = 12;
    // notes as an install before the upgrade holds them: `^id` marks in the text, old links, not converted yet
    for (let i = 0; i < count; i++) {
      const id = await note(place, `Old ${i}`, `words of ${i}\n`);
      await seedQ(`UPDATE content_nodes SET markdown = $2, anchor_form = 0 WHERE id = $1`, [id, `words of ${i} ^old${i}\n\nsee [[Old ${(i + 1) % count}#^old${(i + 1) % count}]]\n`]);
    }
    const zip = await download(place);
    // the upgrade job then converts every note here: each one's text now differs from the backup's
    await repairBlockMarkers({ workspaceId: place.ws });
    const opened = await openBackupUpload(place.owner.id, await upload(place, zip));
    let reads = 0;
    const counting: BackupReader = { ...opened, readNote: (id) => { reads++; return opened.readNote(id); } };
    const preview = await previewBackupRestore(place.owner, place.ws, counting, "merge", place.personal, null);
    expect(preview.counts.notes_unchanged).toBe(count);
    expect(reads).toBeLessThan(8 * count);
  });
});
