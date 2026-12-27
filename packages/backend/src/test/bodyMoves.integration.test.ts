// What an editor says it moved, stored with the edit of its version (note_body_edits.moves, migration 356; services/bodyEdits.ts).
// It is kept only as far as the two texts bear it out, and it changes nothing about the text saved or merged.
// realPostgresAlso: the usual save writes it through the SQL function, the general path through its own INSERT
import { ChangeSet } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { countBodyEditMisses } from "../services/bodyEdits.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { buildSourceWorld, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });
const node = async (name: string) => { const n = await openNode(name); open.push(n); return n; };

const BASE = "alpha\n\nbravo\n\ncharlie";
const MOVED = "charlie\n\nalpha\n\nbravo";
const CLAIM = { from: 14, len: 7, at: 0, kind: "block" };
const bodyChange = (moves: unknown[]) => ({
  changes: ChangeSet.of([{ from: 0, insert: "charlie\n\n" }, { from: 12, to: 21 }], BASE.length).toJSON(), device: "test-device", moves,
});

/** The moves of the note's edits, in the order the versions were made. */
const movesOf = async (noteId: string) => (await q<{ moves: unknown }>(
  `SELECT e.moves FROM note_body_edits e JOIN note_versions v ON v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key
    WHERE e.note_id = $1 ORDER BY v.clock_wall NULLS FIRST, v.clock_counter, v.ordinal`, [noteId])).rows.map((r) => r.moves);
const textOf = async (world: SourceWorld, id: string) => (await world.call("GET", `/api/nodes/${id}`)).markdown as string;
const newNote = async (world: SourceWorld, markdown: string) =>
  (await world.call("POST", "/api/nodes", { title: "Note", markdown, space_id: world.spaceA })).id as string;

describe.skipIf(!isTestDatabase())("the move records of a save", () => {
  it("are stored with the edit, the device's time no later than the receipt; a claim the texts do not bear out is dropped and the text saved as ever", async () => {
    const n = await node("moves-save");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      expect(MOVED).toBe("charlie\n\nalpha\n\nbravo");
      const save = async (moves: unknown[]) => {
        const id = await newNote(world, BASE);
        await world.call("PATCH", `/api/nodes/${id}`, { markdown: MOVED, base_markdown: BASE, body_change: bodyChange(moves) });
        expect(await textOf(world, id)).toBe(MOVED);
        return (await movesOf(id)).at(-1);
      };
      expect(await save([{ ...CLAIM, movedAt: 1000 }])).toEqual([{ ...CLAIM, movedAt: 1000 }]);
      const before = Date.now();
      const late = (await save([{ ...CLAIM, movedAt: before + 3_600_000 }])) as Array<{ movedAt: number }>;
      expect(late[0]!.movedAt).toBeGreaterThanOrEqual(before);
      expect(late[0]!.movedAt).toBeLessThanOrEqual(Date.now());
      // one true and one false: only the false one goes
      expect(await save([{ ...CLAIM, from: 0 }, CLAIM])).toEqual([CLAIM]);
      for (const lie of [{ ...CLAIM, from: 0 }, { ...CLAIM, at: 1 }, { ...CLAIM, len: 3 }, { ...CLAIM, kind: "section" }, "nonsense"]) {
        expect(await save([lie])).toBeNull();
      }
      expect(await countBodyEditMisses()).toBe(0);
    });
  }, 120_000);

  it("change nothing about what is stored and merged: the same saves with and without them give the same text", async () => {
    const n = await node("moves-merge");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const run = async (moves: unknown[] | null) => {
        const id = await newNote(world, BASE);
        // another writer got there first, so the mover's save is merged by the server
        await world.call("PATCH", `/api/nodes/${id}`, { markdown: `${BASE} more`, base_markdown: BASE });
        const change = moves ? bodyChange(moves) : { ...bodyChange([]), moves: undefined };
        await world.call("PATCH", `/api/nodes/${id}`, { markdown: MOVED, base_markdown: BASE, body_change: change });
        const versions = (await q<{ content: string }>(
          `SELECT b.content FROM note_versions v JOIN blobs b ON b.hash = v.content_hash WHERE v.note_id = $1 AND v.unit = 'body' ORDER BY 1`, [id])).rows.map((r) => r.content);
        return { text: await textOf(world, id), versions, moves: await movesOf(id) };
      };
      const without = await run(null);
      const withRecord = await run([CLAIM]);
      expect({ text: withRecord.text, versions: withRecord.versions }).toEqual({ text: without.text, versions: without.versions });
      expect(withRecord.moves.filter(Boolean).length).toBeGreaterThan(0);
      expect(without.moves.filter(Boolean)).toEqual([]);
      expect(await countBodyEditMisses()).toBe(0);
    });
  }, 120_000);
});
