// Attachments through a random run of everything that happens to them: upload, a picture swapped or pasted, a cover, delete, undo, an earlier version brought back,
// delete for good, the blob clean-up, a backup and its restore. After every step each file is stored byte for byte exactly while a note uses it, and only those who
// may read it fetch it; at the end every note is deleted for good and nothing any note named is left. The world, the model and the steps are in
// helpers/attachmentWorld.ts; how a red run is replayed is in helpers/attachmentTrace.ts.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { randomBytes } from "node:crypto";
import fc from "fast-check";
import { describe, it, expect, afterAll, vi } from "vitest";
import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";
import { pool, q } from "../../db.js";
import { INCLUDE_KNOWN, PROPS_SEED, checkAsync } from "../helpers/propsConfig.js";
import { registerShippedModules } from "../helpers/registerShippedModules.js";
import { isTestDatabase } from "../helpers/testDatabase.js";
import { PEOPLE, call, checkAttachments, dropWorld, newWorld, purgeEverything, takeStep, type AttachmentWorld, type Person, type Step } from "../helpers/attachmentWorld.js";
import { recordMediaFile, storedBytesOf } from "../../services/mediaCatalog.js";
import { mediaFiles } from "../../services/mediaFiles.js";
import { moveInto, place } from "../helpers/backupMoveWorld.js";
import { seedQ } from "../helpers/seedQ.js";
import { workspaceSwitch } from "../helpers/workspaceSwitch.js";
import { persistActor } from "../helpers/persistActor.js";
import { zipEntries } from "../helpers/zipEntries.js";
import { tracesOf, writeAttachmentTrace } from "../helpers/attachmentTrace.js";

registerShippedModules();

vi.mock("../../db.js", async (original) => ({
  ...await original<typeof import("../../db.js")>(), getWorkspaceId: async () => (await import("../helpers/workspaceSwitch.js")).workspaceSwitch.ws,
}));
afterAll(async () => { await pool.end(); });

const TEST = "attachmentLifecycle";
// A run is up to two dozen steps with every file checked after each: 8 runs are about 10 s on PGlite. An explicit PROPS_RUNS (the long rounds) takes up to 200,
// which fits the long command's time limit (the weekly round asks 5000 of every property).
const RUN_CAP = process.env.PROPS_RUNS ? 200 : 8;

/** A draw: the kind of step and three numbers that pick what it acts on among what is there when it runs. */
type Draw = { kind: number; a: number; b: number; c: number };
const WEIGHTS: Array<[Step["op"], number]> = [
  ["upload", 5], ["create", 5], ["save", 6], ["cover", 2], ["trash", 4], ["undelete", 2], ["purge", 4], ["version", 3], ["gc", 1], ["backup", 2], ["restoreBackup", 2],
];
const BAG = WEIGHTS.flatMap(([op, n]) => Array<Step["op"]>(n).fill(op));

/** The step a draw stands for in the world as it is: it prefers one that applies, so a short run still does something. */
function stepOf(world: AttachmentWorld, draw: Draw, n: { files: number; notes: number }): Step {
  const { model } = world;
  const pick = <T,>(list: readonly T[], at: number): T => list[at % list.length]!;
  const files = [...model.files.keys()];
  const notes = [...model.notes].filter(([, note]) => !note.purged);
  let op = BAG[draw.kind % BAG.length]!;
  const open = notes.filter(([, note]) => !note.deleted), closed = notes.filter(([, note]) => note.deleted);
  if (files.length === 0) op = "upload";
  else if (notes.length === 0 && op !== "gc" && op !== "upload") op = "create";
  else if ((op === "purge" || op === "undelete") && closed.length === 0) op = "trash";
  else if (op === "restoreBackup" && !world.backup) op = "backup";
  if ((op === "save" || op === "cover" || op === "version" || op === "trash") && open.length === 0) op = "create";
  const some = (at: number, at2: number): string[] => [...new Set(at % 4 === 0 ? [] : at % 4 === 1 ? [pick(files, at2), pick(files, at2 >> 3)] : [pick(files, at2)])];
  const onNote = (list: typeof notes) => { const [name, note] = pick(list, draw.a); return { note: name, who: pick(note.members, draw.b) as Person }; };
  switch (op) {
    case "upload": return { op, who: pick(PEOPLE, draw.a), file: `f${n.files++}` };
    case "create": { const space = draw.a % 2 ? "A" : "B"; return { op, who: draw.b % 2 ? "owner" : space === "A" ? "alice" : "bob", note: `n${n.notes++}`, space, files: some(draw.c, draw.a >> 1) }; }
    case "save": return { op, ...onNote(open), files: some(draw.c, draw.c >> 2) };
    case "cover": return { op, ...onNote(open), file: draw.c % 3 === 0 ? null : pick(files, draw.c) };
    case "trash": return { op, ...onNote(open) };
    case "undelete": return { op, ...onNote(closed) };
    case "purge": return { op, note: pick(closed, draw.a)[0] };
    case "version": return { op, ...onNote(open), back: draw.c % 4 };
    default: return { op } as Step;
  }
}

/** The steps of one run, each checked. A failing random run (`draws`) writes its steps as a trace and names it; a scripted list is its own trace, so it writes
 *  none (and cannot replace the random run's, or the file being replayed). */
async function play(steps: readonly Step[] | { draws: readonly Draw[] }, strict = INCLUDE_KNOWN, then: (world: AttachmentWorld) => void = () => undefined): Promise<void> {
  const world = await newWorld((id) => { workspaceSwitch.ws = id; }, strict);
  const done: Step[] = [];
  const step = async (s: Step) => {
    done.push(s);
    await takeStep(world, s);
    await checkAttachments(world, `step ${done.length} ${JSON.stringify(s)}`);
  };
  try {
    if ("draws" in steps) {
      const n = { files: 0, notes: 0 };
      for (const draw of steps.draws) await step(stepOf(world, draw, n));
    } else for (const s of steps) await step(s);
    then(world);
    await purgeEverything(world, step);
  } catch (error) {
    if (!("draws" in steps)) throw error;
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${writeAttachmentTrace(TEST, `${TEST}-${PROPS_SEED}`, done)}`, { cause: error });
  } finally {
    await dropWorld(world);
  }
}

// Shrinking is bounded: every attempt is a whole run, and a red run must still report (with its trace) inside the time limit.
const draws = fc.limitShrink(fc.array(fc.record({ kind: fc.nat(), a: fc.nat(), b: fc.nat(), c: fc.nat() }), { minLength: 12, maxLength: 24, size: "max" }), 40);

describe.skipIf(!isTestDatabase())("attachments through a random run of everything that happens to them", () => {
  it("each file is stored exactly while a note uses it, fetched only by who may read it, and gone once every note is deleted for good", async () => {
    await checkAsync(fc.asyncProperty(draws, (drawn) => play({ draws: drawn })), RUN_CAP);
  }, process.env.PROPS_RUNS ? 600_000 : 120_000);

  // The one order a short random run seldom draws whole: backed up, deleted for good (the file goes), restored (the file is back).
  it("a backup brings back the file of a note deleted for good after it was made", async () => {
    await play([
      { op: "upload", who: "alice", file: "f0" }, { op: "create", who: "alice", note: "n0", space: "A", files: ["f0"] }, { op: "backup" },
      { op: "trash", who: "alice", note: "n0" }, { op: "purge", note: "n0" }, { op: "restoreBackup" },
    ]);
  }, 120_000);

  // Deliberate (helpers/attachmentWorld.ts, step "backup"): the owner may not open f0 once the only note of its space is gone, so their backup does not carry it,
  // and once the last note naming it is deleted for good the restore brings the note back without it.
  it("a backup carries only the files its maker may read", async () => {
    await play([
      { op: "upload", who: "alice", file: "f0" }, { op: "create", who: "owner", note: "n1", space: "B", files: ["f0"] },
      { op: "create", who: "owner", note: "n2", space: "A", files: ["f0"] }, { op: "trash", who: "owner", note: "n1" }, { op: "purge", note: "n1" },
      { op: "trash", who: "owner", note: "n2" }, { op: "backup" }, { op: "purge", note: "n2" }, { op: "restoreBackup" },
    ]);
  }, 120_000);

  // The clean-up with a file that only an earlier version names: the version still reads back, and brings the file back into the note.
  it("the blob clean-up leaves an earlier version that names a file", async () => {
    await play([
      { op: "upload", who: "alice", file: "f0" }, { op: "create", who: "alice", note: "n0", space: "A", files: ["f0"] },
      { op: "save", who: "alice", note: "n0", files: [] }, { op: "gc" }, { op: "version", who: "alice", note: "n0", back: 1 },
    ], INCLUDE_KNOWN, (world) => expect(world.model.notes.get("n0")!.files, "the earlier version came back").toEqual(["f0"]));
  }, 120_000);

  itFailsBecause(/the backup neither carries the file nor says that it left one out/)(
    "a backup that leaves an attachment of its notes out says so (issue #3684)", async () => {
      const from = await place("attach-silent");
      const filename = `${randomBytes(16).toString("hex")}.pdf`;
      const theirs = Buffer.from("%PDF-1.4 theirs");
      await mediaFiles().write(filename, theirs);
      // Another person's upload that no note claimed for this owner: the owner's note names it and the owner may not open it.
      const other = await persistActor(from.ws, { id: "", name: "Other", role: "editor", type: "human" });
      await recordMediaFile({ workspaceId: from.ws, filename, bytes: storedBytesOf(theirs), uploader: other.id, origin: "upload" });
      // Released, as a permanent delete leaves a file: the note below would otherwise claim it.
      await seedQ(`UPDATE media_files SET released_at = now() WHERE workspace_id = $1 AND filename = $2`, [from.ws, filename]);
      await from.call("POST", "/api/nodes", { title: "Names it", markdown: `[doc](/api/media/${filename})`, space_id: from.personal });
      const res = await call(from.owner, "GET", "/api/backup/full.zip");
      expect(res.status).toBe(200);
      const entries = zipEntries(Buffer.from(await res.arrayBuffer()));
      const said = ["README.txt", ".onden/manifest.json"].some((name) => /沒有附上的附件|attachments_left_out/.test(entries.get(name)?.toString("utf8") ?? ""));
      expect(entries.has(`attachments/${filename}`) || said, "the backup neither carries the file nor says that it left one out").toBe(true);
    }, 120_000);

  // What the random run leaves out (PROPS_INCLUDE_KNOWN=1 asks it too), each pinned to the reason it fails today.
  itFailsBecause(/the picture an earlier version shows is not in the new workspace/)(
    "a workspace moved with its version history brings the files earlier versions name (issue #3600)", async () => {
      // Source: a note shows a picture, then no longer does; its history still does. The backup with history is moved to a new server (the old disk is gone).
      const from = await place("attach-from");
      const filename = `${randomBytes(16).toString("hex")}.pdf`;
      const earlier = Buffer.from("%PDF-1.4 earlier");
      await mediaFiles().write(filename, earlier);
      await recordMediaFile({ workspaceId: from.ws, filename, bytes: storedBytesOf(earlier), uploader: from.owner.id, origin: "upload" });
      const note = await from.call("POST", "/api/nodes", { title: "Sketch", markdown: `![](/api/media/${filename})`, space_id: from.personal }) as { id: string };
      await from.call("PATCH", `/api/nodes/${note.id}`, { markdown: "no picture now" });
      const zip = await call(from.owner, "GET", "/api/backup/full.zip?history=1");
      expect(zip.status).toBe(200);
      const bytes = Buffer.from(await zip.arrayBuffer());
      await mediaFiles().remove(filename);
      const to = await place("attach-to");
      expect((await moveInto(to, bytes)).status).toBe("done");
      const carried = (await q<{ n: string }>(
        `SELECT count(*)::text AS n FROM note_versions v JOIN blobs b ON b.hash = v.content_hash WHERE v.workspace_id = $1 AND b.content LIKE '%' || $2 || '%'`,
        [to.ws, filename])).rows[0]!.n;
      expect(Number(carried), "the earlier version came along").toBeGreaterThan(0);
      expect(await mediaFiles().info(filename) !== null, "the picture an earlier version shows is not in the new workspace").toBe(true);
    }, 120_000);

  itFailsBecause(/records left after every note was deleted for good/)(
    "a file uploaded and never saved into a note is cleaned up (issue #3599)", async () => {
      await play([{ op: "upload", who: "alice", file: "f0" }], true);
    }, 120_000);

  for (const trace of tracesOf<Step>(TEST)) {
    it(`replays ${trace.file}`, async () => { await play(trace.steps); }, 120_000);
  }
});
