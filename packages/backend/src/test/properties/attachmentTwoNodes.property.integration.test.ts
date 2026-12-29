// Attachments on two of the owner's own nodes through a random run: a device (B) and its server (A), each with its own database and its own file storage. Either
// side uploads, saves, swaps a picture, deletes, undoes and deletes for good; a "sync" is the change bundles both ways and then the attachment round the device runs
// (services/mediaReplication.ts). After every sync each node holds every file its notes name, byte for byte, and someone who is not in the notes' space gets none of
// them; at the end every note is deleted for good and no node holds a file any note ever named, except one written on one node while the other deleted that note for
// good, which the rescue list still names (a write the delete had not held: services/noteRescues.ts).
//
// The attachment round is the product's own (syncMediaWithHub); only its HTTP call is answered in process, from the server node's storage and the two questions its
// routes ask (routes/peer.ts: manifestFor, referencedAmong). The device credential and the routes' own checks are not exercised here.
//
// A step is plain data naming things by the names the run gave them; a red run writes them as a trace (helpers/attachmentTrace.ts).
//
// SAFETY: node databases (a PGlite each, or a database of the `_test` server), closed at the end; the file storage is a temporary folder per node.

import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { mediaRefs } from "@onden/markdown";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";
import { q } from "../../db.js";
import { awaitMediaRemovals, removeMediaFiles } from "../../services/media.js";
import { recordMediaFile, storedBytesOf } from "../../services/mediaCatalog.js";
import { diskMediaFiles, useMediaFiles, type MediaFiles } from "../../services/mediaFiles.js";
import { syncMediaWithHub } from "../../services/mediaReplication.js";
import { saveNoteRescueAsNote } from "../../services/noteRescues.js";
import { manifestFor, referencedAmong, referencedMedia } from "../../services/workspaceMedia.js";
import { rescuesOfDeadNotes } from "../../spine/stampedMerge/index.js";
import { call } from "../helpers/attachmentWorld.js";
import { tracesOf, writeAttachmentTrace } from "../helpers/attachmentTrace.js";
import { onNode, type RealNode } from "../helpers/distSim/realNode.js";
import { INCLUDE_KNOWN, PROPS_SEED, checkAsync } from "../helpers/propsConfig.js";
import { setModulesOn } from "../helpers/setModulesOn.js";
import { admit, bundleFor, markWorld, peerOf, take, type Peer } from "../helpers/stampedBundleWorld.js";
import { buildSourceWorld, capture, fillFrom, openNode, type SourceWorld } from "../helpers/stampedWorld.js";

type Side = "A" | "B";
type Step =
  | { op: "upload"; side: Side; file: string }
  | { op: "create" | "save"; side: Side; note: string; files: string[] }
  | { op: "trash" | "undelete" | "purge"; side: Side; note: string }
  | { op: "sync" };

/** What the attachment round asks the server, answered from what the server held when the round began. */
const hub = vi.hoisted(() => ({ on: "", answer: null as null | ((path: string, init: { method: string; body?: Uint8Array }) => Promise<Response>) }));
vi.mock("../../services/hubCall.js", async (original) => ({
  ...await original<typeof import("../../services/hubCall.js")>(), callHub: async (_url: string, path: string, init: { method: string; body?: Uint8Array }) => hub.answer!(path, init),
}));
// One process holds both nodes, and both have the same workspace id: the list of referenced names kept per workspace (services/workspaceMedia.ts) is told them apart.
vi.mock("../../services/sync/index.js", async (original) => {
  const real = await original<typeof import("../../services/sync/index.js")>();
  return { ...real, workspaceHead: async (ws: string) => `${hub.on}:${await real.workspaceHead(ws)}` };
});

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const TEST = "attachmentTwoNodes";

type World = { peers: Record<Side, Peer>; source: SourceWorld; dirs: Record<Side, string>; storage: Record<Side, MediaFiles> };
let world: World;
const nodes: RealNode[] = [];

/** Run `fn` on a node's database and its file storage. */
const on = <T,>(side: Side, fn: (p: Peer) => Promise<T>): Promise<T> => {
  const p = world.peers[side];
  return onNode(p.node, async () => {
    useMediaFiles(world.storage[side]);
    hub.on = side;
    const result = await fn(p);
    await awaitMediaRemovals();
    return result;
  });
};

beforeAll(async () => {
  if (!isTestDb) return;
  const na = await openNode("a"), nb = await openNode("b");
  nodes.push(na, nb);
  const source = await buildSourceWorld(na);
  const a = peerOf("A", na, source);
  await markWorld(a);
  await fillFrom(nb, source, await capture(na, source, 12_000));
  const b = peerOf("B", nb, source);
  await admit(b, a);
  await admit(a, b);
  for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
  const dirs = { A: mkdtempSync(join(tmpdir(), "onden-attach-a-")), B: mkdtempSync(join(tmpdir(), "onden-attach-b-")) };
  world = { peers: { A: a, B: b }, source, dirs, storage: { A: diskMediaFiles(dirs.A), B: diskMediaFiles(dirs.B) } };
}, 180_000);

afterAll(async () => {
  for (const n of nodes.splice(0)) await n.close().catch(() => undefined);
  for (const dir of Object.values(world?.dirs ?? {})) rmSync(dir, { recursive: true, force: true });
});

/** The change bundles both ways, then the device's attachment round with the server. */
async function sync(): Promise<void> {
  const { A, B } = world.peers;
  for (const [from, to] of [[A, B], [B, A]] as const) {
    const bundle = await bundleFor(from, to);
    const side = to.name as Side;
    useMediaFiles(world.storage[side]);
    await take(to, bundle);
    await awaitMediaRemovals();
  }
  const names = await on("B", (b) => referencedMedia(b.ws));
  const asked = await on("A", async (a) => ({ manifest: await manifestFor(a.ws, names), may: await referencedAmong(a.ws, names) }));
  hub.answer = async (path, init) => {
    const name = path.split("/").pop()!;
    if (path === "/api/peer/media/manifest") return Response.json(asked.manifest);
    if (!asked.may.has(name)) return Response.json({ error: "not_found" }, { status: 404 });
    if (init.method === "PUT") { await world.storage.A.writeIfAbsent(name, init.body!); return new Response(null, { status: 204 }); }
    return new Response(new Uint8Array((await world.storage.A.read(name))!));
  };
  const status = await on("B", (b) => syncMediaWithHub(b.ws, "https://server", "credential"));
  expect(status).toMatchObject({ pending: 0, differing: 0, lastError: null });
}

type Run = {
  /** Model names of this run's notes and files, with the id or address each stands for. */
  notes: Map<string, string>; files: Map<string, { name: string; bytes: Buffer; side: Side; named: boolean }>; strict: boolean;
  /** Since the last sync: the files each side wrote into a note, and the notes each side deleted for good. */
  wrote: Array<{ side: Side; note: string; files: string[] }>; purged: Array<{ side: Side; note: string }>;
  /** Files written into a note the other node deleted for good without having seen that write: the only ones a rescue may keep. */
  unheld: Set<string>;
};

const noteOn = (side: Side, id: string) => on(side, async (p) => (await q<{ deleted: boolean }>(
  `SELECT deleted_at IS NOT NULL AS deleted FROM content_nodes WHERE workspace_id = $1 AND id = $2`, [p.ws, id])).rows[0]);

/** The node's rescue list, as text to look an address up in. */
const rescuedOn = (side: Side) => on(side, async (p) => JSON.stringify(await rescuesOfDeadNotes(p.ws)));

const textOf = (run: Run, files: readonly string[]) => [`text ${randomUUID().slice(0, 8)}`, ...files.map((f) => `[doc](/api/media/${run.files.get(f)!.name})`)].join("\n\n");

/** Do `step` where it applies (its note is on that side, its files are stored there); a step that does not apply is passed over, on a replay too. */
async function act(run: Run, step: Step): Promise<void> {
  if (step.op === "sync") {
    await sync();
    for (const w of run.wrote) if (run.purged.some((p) => p.note === w.note && p.side !== w.side)) w.files.forEach((f) => run.unheld.add(f));
    run.wrote = [];
    run.purged = [];
    return;
  }
  const { side } = step;
  if (step.op === "upload") {
    const bytes = Buffer.from(`%PDF-1.4 ${randomBytes(12).toString("hex")}`);
    const name = `${randomBytes(16).toString("hex")}.pdf`;
    // As storeMedia does (services/media.ts): the bytes on this node, and a record of who uploaded them that stays on it.
    await on(side, async (p) => {
      await world.storage[side].write(name, bytes);
      await recordMediaFile({ workspaceId: p.ws, filename: name, bytes: storedBytesOf(bytes), uploader: p.owner.id, origin: "upload" });
    });
    run.files.set(step.file, { name, bytes, side, named: false });
    return;
  }
  if ("files" in step) {
    if (step.files.some((f) => !run.files.has(f))) return;
    for (const f of step.files) if (!(await world.storage[side].read(run.files.get(f)!.name))) return;
    if (step.op === "create") {
      const id = randomUUID();
      await on(side, (p) => p.call("POST", "/api/nodes", { id, title: `${step.note} ${id.slice(0, 6)}`, markdown: textOf(run, step.files), space_id: world.source.spaceA }));
      run.notes.set(step.note, id);
    } else {
      const id = run.notes.get(step.note);
      if (!id || (await noteOn(side, id))?.deleted !== false) return;
      await on(side, (p) => p.call("PATCH", `/api/nodes/${id}`, { markdown: textOf(run, step.files) }));
    }
    for (const f of step.files) run.files.get(f)!.named = true;
    run.wrote.push({ side, note: step.note, files: step.files });
    return;
  }
  const id = run.notes.get(step.note);
  const note = id ? await noteOn(side, id) : undefined;
  if (!id || !note || note.deleted !== (step.op !== "trash")) return;
  await on(side, async (p) => {
    if (step.op === "trash") await p.call("DELETE", `/api/nodes/${id}`);
    else if (step.op === "undelete") await p.call("POST", `/api/nodes/${id}/undelete`);
    else {
      const preview = await p.call("GET", `/api/nodes/${id}/purge-preview`) as { ids: string[] };
      await p.call("POST", `/api/nodes/${id}/purge`, { expected_ids: preview.ids });
      run.purged.push({ side, note: step.note });
    }
  });
}

/** Just after a sync: each node holds what its notes name, and a member who is not in their space gets none of it. */
async function checkQuiet(run: Run, after: string): Promise<void> {
  const wrong: string[] = [];
  for (const side of ["A", "B"] as const) {
    await on(side, async (p) => {
      const named = new Set((await q<{ markdown: string | null }>(`SELECT markdown FROM content_nodes WHERE workspace_id = $1`, [p.ws])).rows.flatMap((r) => mediaRefs(r.markdown ?? "")));
      for (const [f, file] of run.files) {
        const stored = await world.storage[side].read(file.name);
        if (named.has(file.name) && !stored) wrong.push(`node ${side}: a note names ${f} and the node does not hold it`);
        if (stored && !stored.equals(file.bytes)) wrong.push(`node ${side}: ${f} has other bytes`);
        // `friend` reads space B and not space A, where every note of the run is. A file no note of this node names any more, on the node that did not upload it
        // (no upload record there), is left out here (pinned below).
        if (!run.strict && side !== file.side && !named.has(file.name)) continue;
        const got = (await call(world.source.friend, "GET", `/api/media/${file.name}`)).status;
        if (got !== 404) wrong.push(`node ${side}: a member outside the notes' space is told ${got} for ${f}`);
      }
    });
  }
  expect(wrong, `after ${after}: ${wrong.join("; ")}`).toEqual([]);
}

/** Every note of the run deleted for good, from whichever node still holds it, until none has one: then no node holds a file a note ever named, unless a delete had not
 *  held the write that named it and its rescue list still does. */
async function purgeAll(run: Run, step: (s: Step) => Promise<void>): Promise<void> {
  await step({ op: "sync" });
  for (let round = 0; round < 3; round++) {
    for (const side of ["A", "B"] as const) {
      for (const [note, id] of run.notes) {
        const held = await noteOn(side, id);
        if (!held) continue;
        if (!held.deleted) await step({ op: "trash", side, note });
        await step({ op: "purge", side, note });
      }
      await step({ op: "sync" });
    }
  }
  const left: string[] = [];
  for (const side of ["A", "B"] as const) {
    for (const [note, id] of run.notes) if (await noteOn(side, id)) left.push(`node ${side} still holds note ${note}`);
    const rescued = await rescuedOn(side);
    for (const [f, file] of run.files) {
      if (file.named && !(run.unheld.has(f) && rescued.includes(file.name)) && await world.storage[side].read(file.name)) left.push(`node ${side} still holds ${f}, which nothing uses`);
    }
  }
  expect(left, "after every note was deleted for good").toEqual([]);
}

/** `traced`: the random run, whose failing steps are written as a trace; a scripted or replayed list writes none. */
async function play(steps: (run: Run, step: (s: Step) => Promise<void>) => Promise<void>, { strict = INCLUDE_KNOWN, traced = false } = {}): Promise<void> {
  const run: Run = { notes: new Map(), files: new Map(), strict, wrote: [], purged: [], unheld: new Set() };
  const done: Step[] = [];
  const step = async (s: Step) => {
    done.push(s);
    await act(run, s);
    if (s.op === "sync") await checkQuiet(run, `step ${done.length}`);
  };
  let finished = false;
  try {
    await steps(run, step);
    await purgeAll(run, step);
    finished = true;
  } catch (error) {
    if (!traced) throw error;
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${writeAttachmentTrace(TEST, `${TEST}-${PROPS_SEED}`, done)}`, { cause: error });
  } finally {
    // Both nodes live on: a run that stopped half way leaves no note or file for the next one.
    if (!finished) await clear(run);
  }
}

/** Delete every note of a stopped run for good and drop its files; whatever refuses is left (the failure being reported is the run's). */
async function clear(run: Run): Promise<void> {
  const quietly = (s: Step) => act(run, s).catch(() => undefined);
  await quietly({ op: "sync" });
  for (const side of ["A", "B"] as const) {
    for (const note of run.notes.keys()) {
      await quietly({ op: "trash", side, note });
      await quietly({ op: "purge", side, note });
    }
    await quietly({ op: "sync" });
    for (const file of run.files.values()) {
      await on(side, (p) => removeMediaFiles(p.ws, [file.name])).catch(() => undefined);
    }
  }
}

/** A draw: the kind of step, its side, and numbers that pick what it acts on among what is there. */
type Draw = { kind: number; side: boolean; a: number; b: number };
const BAG: Array<Step["op"]> = ["upload", "upload", "create", "create", "save", "save", "save", "trash", "trash", "undelete", "undelete", "purge", "purge", "sync", "sync", "sync"];
function stepOf(run: Run, draw: Draw, n: { files: number; notes: number }): Step {
  const side: Side = draw.side ? "A" : "B";
  const files = [...run.files.keys()], notes = [...run.notes.keys()];
  const pick = (list: string[], at: number) => list[at % list.length]!;
  let op = BAG[draw.kind % BAG.length]!;
  if (files.length === 0 && op !== "sync") op = "upload";
  else if (notes.length === 0 && op !== "sync" && op !== "upload") op = "create";
  const some = () => (draw.b % 4 === 0 ? [] : [pick(files, draw.b >> 2)]);
  switch (op) {
    case "upload": return { op, side, file: `f${n.files++}` };
    case "create": return { op, side, note: `n${n.notes++}`, files: some() };
    case "save": return { op, side, note: pick(notes, draw.a), files: some() };
    case "sync": return { op };
    default: return { op, side, note: pick(notes, draw.a) };
  }
}

// Shrinking is bounded: every attempt is a whole run (up to about 10 s), and a red run must still report its failure (and trace) inside the time limit; a
// longer shrink ends as a bare timeout. The long run, with its longer limit, shrinks further.
const draws = fc.limitShrink(fc.array(fc.record({ kind: fc.nat(), side: fc.boolean(), a: fc.nat(), b: fc.nat() }), { minLength: 8, maxLength: 16, size: "max" }), process.env.PROPS_RUNS ? 20 : 4);

describe.runIf(isTestDb)("attachments on a device and its server through a random run", () => {
  it("each node holds what its notes name after every sync, and nothing once every note is deleted for good", async () => {
    // Both nodes live on from run to run (building them is most of the time); each run has notes and files of its own.
    await checkAsync(fc.asyncProperty(draws, async (drawn) => {
      const n = { files: 0, notes: 0 };
      await play(async (run, step) => { for (const draw of drawn) await step(stepOf(run, draw, n)); }, { traced: true });
    }), process.env.PROPS_RUNS ? 60 : 4); // 4 runs are about 10 s; an explicit PROPS_RUNS takes up to 60, which fits the long command's time limit
  }, process.env.PROPS_RUNS ? 600_000 : 120_000);

  // What a short random run seldom draws: the device deletes a note it was handed, undoes that, and deletes it for good.
  it("a note deleted, brought back and deleted for good on the device keeps and then drops its file on both nodes", async () => {
    await play(async (run, step) => {
      await step({ op: "upload", side: "A", file: "f0" });
      await step({ op: "create", side: "A", note: "n0", files: ["f0"] });
      await step({ op: "sync" });
      await step({ op: "trash", side: "B", note: "n0" });
      await step({ op: "sync" });
      await step({ op: "undelete", side: "B", note: "n0" });
      await step({ op: "sync" });
      expect((await noteOn("A", run.notes.get("n0")!))?.deleted).toBe(false);
      await step({ op: "trash", side: "B", note: "n0" });
      await step({ op: "purge", side: "B", note: "n0" });
      await step({ op: "sync" });
      expect(await noteOn("A", run.notes.get("n0")!)).toBeUndefined();
      for (const side of ["A", "B"] as const) expect(await world.storage[side].read(run.files.get("f0")!.name), `node ${side}`).toBeNull();
    });
  }, 120_000);

  // The other node wrote a file into a note this one had already deleted for good: the delete had not held that write, so both list it as a rescue, the node
  // that has the file keeps it, and saving the rescue as a note brings the file across.
  it("a file named only by a write a permanent delete had not held is kept for the rescue, and reaches the node that saves it as a note", async () => {
    await play(async (run, step) => {
      await step({ op: "upload", side: "B", file: "f0" });
      await step({ op: "create", side: "A", note: "n0", files: [] });
      await step({ op: "sync" });
      await step({ op: "trash", side: "A", note: "n0" });
      await step({ op: "purge", side: "A", note: "n0" });
      await step({ op: "save", side: "B", note: "n0", files: ["f0"] });
      await step({ op: "sync" });
      const { name } = run.files.get("f0")!;
      for (const side of ["A", "B"] as const) expect(await rescuedOn(side), `rescue list of node ${side}`).toContain(name);
      expect(await world.storage.B.read(name), "node B keeps it").not.toBeNull();
      const saved = await on("A", (a) => saveNoteRescueAsNote(a.owner, a.ws, run.notes.get("n0")!, "rescued"));
      run.notes.set("n1", saved.note_id);
      await step({ op: "sync" }); // checkQuiet: node A now holds what its new note names
      for (const side of ["A", "B"] as const) expect(await rescuedOn(side), `rescue list of node ${side} after saving`).not.toContain(name);
    });
  }, 120_000);

  // What the random run leaves out (PROPS_INCLUDE_KNOWN=1 asks it too).
  itFailsBecause(/node B: a member outside the notes' space is told 200 for f0/)(
    "a picture a node was handed by the other one stays closed to a member outside the note's space after the note drops it (issue #3645)", async () => {
      await play(async (_run, step) => {
        await step({ op: "upload", side: "A", file: "f0" });
        await step({ op: "create", side: "A", note: "n0", files: ["f0"] });
        await step({ op: "sync" });
        await step({ op: "save", side: "A", note: "n0", files: [] });
        await step({ op: "sync" });
      }, { strict: true });
    }, 120_000);

  for (const trace of tracesOf<Step>(TEST)) {
    it(`replays ${trace.file}`, async () => { await play(async (_run, step) => { for (const s of trace.steps) await step(s); }); }, 120_000);
  }
});
