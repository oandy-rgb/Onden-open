// The editor names the version its save is based on (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §4 batch 2; services/bodyEdits.ts):
//   PATCH /api/nodes/:id takes `based_on_version` with `base_markdown`; the edit of the version it makes is recorded on exactly that version
//   (note_body_edits.parent_by = 'editor'), also when two versions hold the same text (a change undone: A → B → A → C), where the text alone cannot say which;
//   a version that is not the note's, not of that text, or no key at all is never a refusal: the save stands and the parent is found by the text (`hash`) as before.
//   The read of one note (GET /api/nodes/:id) says which version its text is (`body_version`), and the save's reply says the version it made; a text that is
//   no version of the note (it was written behind the version log) says null. The reads of many notes (sync delta, /api/sync/nodes, bootstrap) do not say it:
//   hashing every text there costs every read what only the note being opened needs (the measurement is in the proposal, §4 batch 2).
// Both engines: every node is a database of its own (helpers/stampedWorld.ts openNode).
import { ChangeSet } from "@codemirror/state";
import { makePatch } from "@onden/markdown";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../utils.js";
import { q } from "../db.js";
import * as statistics from "../spine/senderStatistics.js";
import { countBodyEditMisses } from "../services/bodyEdits.js";
import { buildBootstrap } from "../services/sync/bootstrap.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { buildSourceWorld, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { transactionsOf } from "./helpers/transactionsOf.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });
const node = async (name: string) => { const n = await openNode(name); open.push(n); return n; };

const reference = (id: string, key: string) => `v:${sha256Hex(`${id}:${key}`)}`;

type Edit = { version_key: string; kind: string; parent_keys: string[]; parent_by: string; source: string; lands: string; ops: unknown[]; text: string };
/** A note's body versions in the order they were made, each with its edit (null fields: none). */
const editsOf = async (noteId: string): Promise<Array<Edit>> => (await q<Edit>(
  `SELECT v.version_key, v.kind, e.parent_keys, e.parent_by, e.source, e.lands, e.ops, b.content AS text
     FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
     LEFT JOIN note_body_edits e ON e.note_id = v.note_id AND e.version_key = v.version_key
    WHERE v.note_id = $1 AND v.unit = 'body' ORDER BY v.clock_wall NULLS FIRST, v.clock_counter, v.ordinal`, [noteId])).rows;
const newNote = async (world: SourceWorld, markdown: string) =>
  (await world.call("POST", "/api/nodes", { title: "Note", markdown, space_id: world.spaceA })).id as string;
const changesOf = (from: number, to: number, insert: string, length: number) => ({ changes: ChangeSet.of([{ from, to, insert }], length).toJSON(), device: "test-device" });

describe.skipIf(!isTestDatabase())("the editor's save names its base version (batch 2)", () => {
  it("a save with based_on_version is recorded on that version (editor); its reply names the version it made, and a read of the note names the same", async () => {
    const n = await node("editor-parent");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "Hello world");
      const created = (await editsOf(id))[0]!.version_key;
      const read = await world.call("GET", `/api/nodes/${id}`);
      expect(read.body_version, "what the editor loads says which version that text is").toBe(reference(id, created));

      const saved = await world.call("PATCH", `/api/nodes/${id}`, {
        markdown: "Hello, world", base_markdown: "Hello world", based_on_version: created, body_change: changesOf(5, 5, ",", 11),
      });
      const [, second] = await editsOf(id);
      expect(second).toMatchObject({ parent_by: "editor", parent_keys: [created], source: "typed", lands: "exact", ops: [[5, 0, ","]] });
      expect(saved.body_version, "the save's reply: the version that save made").toBe(reference(id, second!.version_key));
      expect((await world.call("GET", `/api/nodes/${id}`)).body_version).toBe(reference(id, second!.version_key));

      // the next save names the version the reply gave
      const next = await world.call("PATCH", `/api/nodes/${id}`, { markdown: "Hello, world!", base_markdown: "Hello, world", based_on_version: saved.body_version });
      const [, , third] = await editsOf(id);
      expect(third).toMatchObject({ parent_by: "editor", parent_keys: [second!.version_key], source: "derived" });
      expect(next.body_version).toBe(reference(id, third!.version_key));

      // a save that changes nothing is a noop and still says which version the text is
      const same = await world.call("PATCH", `/api/nodes/${id}`, { markdown: "Hello, world!", base_markdown: "Hello, world!", based_on_version: next.body_version });
      expect(same).toMatchObject({ noop: true, body_version: reference(id, third!.version_key) });
      expect(await countBodyEditMisses()).toBe(0);
    });
  }, 120_000);

  it("a change undone (A → B → A → C): the save is recorded on the version it names, not on the one the text alone picks", async () => {
    const n = await node("editor-parent-undone");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "A");
      const firstA = (await editsOf(id))[0]!.version_key;
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "B", base_markdown: "A", based_on_version: firstA });
      const secondA = (await world.call("PATCH", `/api/nodes/${id}`, { markdown: "A", base_markdown: "B" })).body_version as string;
      const secondKey = (await editsOf(id)).at(-1)!.version_key;
      expect(secondA).toBe(reference(id, secondKey));
      expect(secondA).not.toBe(reference(id, firstA));
      expect((await world.call("GET", `/api/nodes/${id}`)).body_version, "two versions hold \"A\": the read names the newest").toBe(secondA);

      // C made on the second A
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "AC", base_markdown: "A", based_on_version: secondA });
      expect((await editsOf(id)).at(-1)).toMatchObject({ parent_by: "editor", parent_keys: [secondKey] });
      const ac = (await editsOf(id)).at(-1)!.version_key;
      // a device that loaded the first A, was offline, and saves now: the text alone would pick the second A
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "AD", base_markdown: "A", based_on_version: reference(id, firstA) });
      // one paragraph, changed by both: the merge is a conflict, so what it left out ("AC") is not recorded as held (eg-walker-step3 §4.1)
      expect((await editsOf(id)).at(-1), "the version the writer named, not the newest one holding \"A\"").toMatchObject({ parent_by: "editor", parent_keys: [firstA] });
      const ad = (await editsOf(id)).at(-1)!.version_key;
      // the same save without the name is found by the text (the newest "A": the second)
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "AE", base_markdown: "A" });
      expect((await editsOf(id)).at(-1)).toMatchObject({ parent_by: "hash", parent_keys: [secondKey] });
      expect(await countBodyEditMisses()).toBe(0);
    });
  }, 120_000);

  it("a name that is wrong never refuses the save: another note's version, a version of another text, a string that is no key — the parent is found by the text", async () => {
    const n = await node("editor-parent-wrong");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "one");
      const other = await newNote(world, "one");
      const mine = (await editsOf(id))[0]!.version_key;
      const theirs = (await editsOf(other))[0]!.version_key;
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "one two" });
      const second = (await editsOf(id))[1]!.version_key;

      // another note's version (holding the same text)
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "one two three", base_markdown: "one two", based_on_version: theirs });
      expect((await editsOf(id)).at(-1)).toMatchObject({ parent_by: "hash", parent_keys: [second] });
      // a version of this note whose text is not the base
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "one two three four", base_markdown: "one two three", based_on_version: mine });
      expect((await editsOf(id)).at(-1)).toMatchObject({ parent_by: "hash", parent_keys: [(await editsOf(id)).at(-2)!.version_key] });
      // a name with no base text: the base is what the note held, the name is not read
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "one two three four five", based_on_version: mine });
      expect((await editsOf(id)).at(-1)!.parent_by).not.toBe("editor");
      // things that are no key at all, or not a string
      for (const junk of ["not a key", "s:", "", 12, null, { s: "x" }, "s:" + "x".repeat(400)]) {
        const before = (await editsOf(id)).length;
        const text = `one two three four five six ${before}`;
        await world.call("PATCH", `/api/nodes/${id}`, { markdown: text, base_markdown: (await editsOf(id)).at(-1)!.text, based_on_version: junk });
        const after = await editsOf(id);
        expect(after, `a save naming ${JSON.stringify(junk)?.slice(0, 20)} is stored`).toHaveLength(before + 1);
        expect(after.at(-1)).toMatchObject({ parent_by: "hash", text });
      }
      expect(await countBodyEditMisses()).toBe(0);
    });
  }, 180_000);

  it("a text that is no version of the note says no version: written behind the version log, null; and a save over it still goes on the latest version", async () => {
    const n = await node("editor-parent-null");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "as versioned");
      await seedQ(`UPDATE content_nodes SET markdown = 'written behind the log' WHERE id = $1`, [id]);
      expect((await world.call("GET", `/api/nodes/${id}`)).body_version, "no version holds that text").toBeNull();
      const created = (await editsOf(id))[0]!.version_key;
      const saved = await world.call("PATCH", `/api/nodes/${id}`, { markdown: "written behind the log, then more", base_markdown: "written behind the log", based_on_version: created });
      expect((await editsOf(id)).at(-1), "the name holds another text: not taken").toMatchObject({ parent_by: "latest", parent_keys: [created] });
      expect(saved.body_version).toBe(reference(id, (await editsOf(id)).at(-1)!.version_key));
    });
  }, 120_000);

  it("a save that names its version is recorded in the one statement the usual save is (no savepoint, no look-ups of its own): as many statements as the same save naming nothing, right name or wrong", async ({ onTestFinished }) => {
    const n = await node("editor-parent-statements");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      // Every 32nd root write also checks planner statistics and may run ANALYZE.
      // Keep that unrelated maintenance out of all three counts. Its cadence is
      // covered separately by growingTablesStatistics.integration.test.ts.
      const maintenance = vi.spyOn(statistics, "refreshStatisticsOfGrowingTables").mockResolvedValue(undefined);
      onTestFinished(() => { maintenance.mockRestore(); });
      const statementsOf = async (id: string, body: Record<string, unknown>): Promise<number> => {
        const { txs } = await transactionsOf(() => world.call("PATCH", `/api/nodes/${id}`, body));
        return txs.reduce((sum, t) => sum + t.statements, 0);
      };
      const asked = async (name: (made: string) => string | undefined): Promise<{ statements: number; edit: Edit }> => {
        const id = await newNote(world, "A line of the note.\n");
        const made = (await editsOf(id))[0]!.version_key;
        const based_on_version = name(made);
        const statements = await statementsOf(id, { markdown: "A line of the note.\nAnd another.\n", base_markdown: "A line of the note.\n", ...(based_on_version ? { based_on_version } : {}) });
        return { statements, edit: (await editsOf(id)).at(-1)! };
      };
      const none = await asked(() => undefined);
      const right = await asked((made) => made);
      const wrong = await asked(() => "s:nobody:1:0");
      expect(none.edit.parent_by).toBe("hash");
      expect(right.edit.parent_by).toBe("editor");
      expect(wrong.edit.parent_by, "a name that is no version of the note: found by the text").toBe("hash");
      expect(right.statements, "the name costs no statement of its own").toBe(none.statements);
      expect(wrong.statements).toBe(none.statements);
      expect(await countBodyEditMisses()).toBe(0);
    });
  }, 120_000);

  it("a big note's save goes as a patch against its base (markdown_patch): the name is still read, and holds when the patch's base is the text of that version", async () => {
    const n = await node("editor-parent-patch");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const text = "a line of the note\n".repeat(200);
      const id = await newNote(world, text);
      const made = (await editsOf(id))[0]!.version_key;
      await world.call("PATCH", `/api/nodes/${id}`, { markdown_patch: makePatch(text, `${text}one more\n`), based_on_version: made });
      expect((await editsOf(id)).at(-1)).toMatchObject({ parent_by: "editor", parent_keys: [made], lands: "exact" });
      expect(await countBodyEditMisses()).toBe(0);
    });
  }, 120_000);

  it("the reads of many notes carry no version (sync delta, /api/sync/nodes, full bootstrap): the key is absent, as for a server before it", async () => {
    const n = await node("editor-parent-batch-reads");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "first");
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "first, then second" });
      const newest = (await editsOf(id)).at(-1)!.version_key;
      expect((await world.call("GET", `/api/nodes/${id}`)), "the read of one note says it").toMatchObject({ markdown: "first, then second", body_version: reference(id, newest) });

      const delta = await world.call("GET", "/api/sync?since=0") as { nodes: { upsert: Array<Record<string, unknown>> } };
      const inDelta = delta.nodes.upsert.find((r) => r.id === id);
      expect(inDelta, "the note is in the delta").toMatchObject({ markdown: "first, then second" });
      expect(inDelta).not.toHaveProperty("body_version");

      const projection = await world.call("POST", "/api/sync/nodes", { ids: [id] }) as { nodes: Array<Record<string, unknown>> };
      expect(projection.nodes.find((r) => r.id === id), "/api/sync/nodes").toMatchObject({ markdown: "first, then second" });
      expect(projection.nodes.find((r) => r.id === id)).not.toHaveProperty("body_version");

      const boot = await buildBootstrap(world.owner, world.ws, { slimBodies: false }) as { nodes: Array<Record<string, unknown>> };
      expect(boot.nodes.find((r) => r.id === id), "the full bootstrap").toMatchObject({ markdown: "first, then second" });
      expect(boot.nodes.find((r) => r.id === id)).not.toHaveProperty("body_version");

      // what a client that holds a row without a version does: its save names none and the version is found by the text, as before this field
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "first, then second, third", base_markdown: "first, then second" });
      expect((await editsOf(id)).at(-1)).toMatchObject({ parent_by: "hash", parent_keys: [newest] });
      expect(await countBodyEditMisses()).toBe(0);
    });
  }, 120_000);
});
