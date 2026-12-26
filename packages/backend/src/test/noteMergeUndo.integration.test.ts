// An undo writes the note's body over the text the note shows, as a save does, so its change record says what a save's does: the text it was worked out from
// and the versions it holds (services/nodeUpdate.ts replaceShownBody). Without them another device's words read as words this undo added: taken back on two
// devices they came back, and a paragraph changed after an undo showed twice. Real write routes and change bundles, each node a database of its own.
// Replay a red run: NOTE_UNDO_SEED=<n>.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { makeRng } from "./helpers/distSim/rng.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { MERGE_NOTE_TEXT, exchangeAll, kindOn, loaded, mergeWorld, on, savedFrom, views } from "./helpers/noteMergeWorld.js";
import { fixedCase, seedFrom } from "./helpers/propsConfig.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { exchange, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

/** The paragraph merge switches, off (as the product ships) unless a case turns them on. */
const merge = vi.hoisted(() => ({ on: false }));
vi.mock("../services/eventLog/bodyMerge.js", async (original) => {
  const real = await original<typeof import("../services/eventLog/bodyMerge.js")>();
  return { ...real, get CURRENT_BODY_MERGE_RULE() { return merge.on ? 5 : real.CURRENT_BODY_MERGE_RULE; } };
});
vi.mock("../services/noteMerge/switches.js", async (original) => {
  const real = await original<typeof import("../services/noteMerge/switches.js")>();
  return {
    get PARAGRAPH_MERGE_RULE() { return merge.on ? 5 : real.PARAGRAPH_MERGE_RULE; },
    get SAVE_MERGES_BY_PARAGRAPH() { return merge.on || real.SAVE_MERGES_BY_PARAGRAPH; },
  };
});
registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { merge.on = false; for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** The number of the newest edit event of the note on `p`. */
const lastEdit = (p: Peer, id: string) => on(p, async () => (await q<{ id: string }>(
  `SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_UPDATED' ORDER BY domain_events.id DESC LIMIT 1`, [id])).rows[0]!.id);
const undo = (p: Peer, event: string) => on(p, async () => {
  const result = await restoreEvent(event, { actor: p.owner, workspaceId: p.ws, cascade: false });
  expect(result, p.name).toHaveProperty("restored", true);
});
const lastRecord = (p: Peer, id: string) => on(p, async () => (await q<{ by: string; n: number }>(
  `SELECT e.parent_by AS by, cardinality(e.parent_keys) AS n FROM note_body_edits e JOIN note_versions v ON v.note_id = e.note_id AND v.version_key = e.version_key AND v.unit = 'body'
    WHERE e.note_id = $1 ORDER BY v.clock_wall DESC, v.clock_counter DESC LIMIT 1`, [id])).rows[0]!);
const added = (word: string, para: string) => (t: string) => t.replace(`${para} paragraph.`, `${word} ${para} paragraph.`);
async function shownEverywhere(peers: Peer[], id: string): Promise<string> {
  const seen = await views(peers, id);
  for (const view of seen) expect(view).toEqual(seen[0]);
  return seen[0]!.text;
}

/** Each of three nodes changes a paragraph of its own, and they hear each other: every one shows the merge. */
async function threeMerged() {
  const { peers, id } = await mergeWorld(open, 3);
  const [a, b, c] = peers as [Peer, Peer, Peer];
  await savedFrom(a, id, added("Aw", "First"));
  await savedFrom(b, id, added("Bw", "Second"));
  await savedFrom(c, id, added("Cw", "Third"));
  const events = { b: await lastEdit(b, id), c: await lastEdit(c, id) };
  await exchangeAll(peers);
  expect(await kindOn(b, id)).toBe("merged");
  return { peers, id, a, b, c, events };
}

describe.skipIf(!isTestDatabase())("the change record of an undo says what a save's says", () => {
  it("two nodes undo their own save over one merged view: neither word comes back", async () => {
    const { peers, id, b, c, events } = await threeMerged();
    await undo(b, events.b);
    await undo(c, events.c);
    await exchangeAll(peers);
    const text = await shownEverywhere(peers, id);
    expect(text).toContain("Aw");
    expect(text, text).not.toContain("Bw");
    expect(text, text).not.toContain("Cw");
  }, 600_000);

  it("an undo over a merged view names the versions it holds, as a save of the same text does", async () => {
    const undone = await threeMerged();
    await undo(undone.b, undone.events.b);
    const byUndo = await lastRecord(undone.b, undone.id);
    for (const n of open.splice(0)) await n.close();
    const saved = await threeMerged();
    await savedFrom(saved.b, saved.id, (t) => t.replace("Bw ", ""));
    const bySave = await lastRecord(saved.b, saved.id);
    expect(bySave.n, "the edit's own parent and the three heads").toBe(4);
    expect(byUndo).toEqual(bySave);
  }, 600_000);

  it.each([["conflict"], ["merged"]] as const)("merge on, %s: undo, then change the paragraph the other node added: it shows once", async (kind) => {
    merge.on = true;
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(b, id, (t) => `${kind === "conflict" ? t.replace("First paragraph.", "First section.") : t}\nAdded by B.\n`);
    if (kind === "conflict") await savedFrom(a, id, (t) => t.replace("First paragraph.", "Opening."));
    await savedFrom(a, id, (t) => t.replace("Third paragraph.", "Third paragraph. stays"));
    await savedFrom(a, id, (t) => t.replace("Second paragraph.", "Second paragraph. a0x"));
    const event = await lastEdit(a, id);
    await exchange(a, b);
    await exchange(b, a);
    expect(await kindOn(a, id)).toBe(kind);
    await undo(a, event);
    expect(await loaded(a, id)).not.toContain("a0x");
    await savedFrom(a, id, (t) => t.replace("Added by B.", "Added by B. And more."));
    // B writes on before it hears of either: its version and A's are merged over what the record says they share
    if (kind === "merged") await savedFrom(b, id, (t) => t.replace("Fourth paragraph.", "Fourth paragraph. b1x"));
    await exchangeAll(peers);
    for (const p of peers) {
      const text = await loaded(p, id);
      expect(text.split("Added by B.").length - 1, `${p.name}\n${text}`).toBe(1);
      expect(text, p.name).toContain("And more.");
    }
  }, 600_000);

  /** Rounds of: three nodes change a paragraph each from one text, hear each other, and two of them undo their own save before either hears of the other's. */
  async function bothUndo(seed: number): Promise<void> {
    const rng = makeRng(seed);
    let ran = 0;
    for (let round = 0; round < 5; round++) {
      for (const n of open.splice(0)) await n.close();
      const { peers, id } = await mergeWorld(open, 3);
      const paragraphs = ["First", "Second", "Third", "Fourth"].map((x) => [rng.next(), x] as const).sort((x, y) => x[0] - y[0]).map(([, x]) => x);
      const words = peers.map((p) => `${p.name}r${round}y`);
      const events: string[] = [];
      for (const [i, p] of peers.entries()) {
        const para = paragraphs[i]!, word = words[i]!;
        await savedFrom(p, id, rng.chance(0.5) ? added(word, para) : (t) => t.replace(`${para} paragraph.`, `${para} paragraph. ${word}`));
        events.push(await lastEdit(p, id));
      }
      await exchangeAll(peers);
      const where = `NOTE_UNDO_SEED=${seed} round ${round}`;
      if (await kindOn(peers[0]!, id) !== "merged") continue;
      ran++;
      const stays = rng.int(3);
      for (const [i, p] of peers.entries()) if (i !== stays) await undo(p, events[i]!);
      await exchangeAll(peers);
      const text = await shownEverywhere(peers, id);
      for (const [i, word] of words.entries()) expect(text.split(word).length - 1, `${where}: ${word}\n${text}`).toBe(i === stays ? 1 : 0);
      for (const para of ["First", "Second", "Third", "Fourth"]) expect(text.split(para).length, `${where}: ${para}\n${text}`).toBe(MERGE_NOTE_TEXT.split(para).length);
    }
    expect(ran, `no round showed a merged view, NOTE_UNDO_SEED=${seed}`).toBeGreaterThan(0);
  }

  it("random rounds, two nodes undoing: every word taken back stays taken back", () => bothUndo(seedFrom("NOTE_UNDO_SEED")), 1_800_000);
  it.each([7001, 8123].map((seed) => fixedCase(seed, "rounds in which an undone word once came back")))("the rounds of seed %i again", (seed) => bothUndo(seed), 1_800_000);
});
