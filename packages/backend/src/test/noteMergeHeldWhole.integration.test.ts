// What a save over two versions records as held (services/bodyLineage.ts watchHeldVersions) while one of them is left standing, marked incomplete: the screen can carry the other
// side's deletion, or a line it added that reads like one already there, and parents cannot say "part of that version". Recorded as whole, a later view merged
// from the record loses a paragraph put back, or shows a changed line twice. Real write routes and change bundles, each node a database of its own.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { exchangeAll, kindOn, loaded, mergeWorld, on, savedFrom } from "./helpers/noteMergeWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { exchange, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

/** The paragraph merge as shipped, unless a case goes back to lines (eg-walker-step3 §6). */
const merge = vi.hoisted(() => ({ on: true }));
vi.mock("../services/eventLog/bodyMerge.js", async (original) => {
  const real = await original<typeof import("../services/eventLog/bodyMerge.js")>();
  return { ...real, get CURRENT_BODY_MERGE_RULE() { return merge.on ? real.CURRENT_BODY_MERGE_RULE : real.CURRENT_BODY_MERGE_RULE + 1; } };
});
vi.mock("../services/noteMerge/switches.js", async (original) => {
  const real = await original<typeof import("../services/noteMerge/switches.js")>();
  return { ...real, get SAVE_MERGES_BY_PARAGRAPH() { return merge.on && real.SAVE_MERGES_BY_PARAGRAPH; } };
});
registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { merge.on = true; for (const n of open.splice(0)) await n.close().catch(() => undefined); });

type History = {
  name: string;
  /** Text added to the note before the two sides part. */
  start?: (t: string) => string;
  /** What B does besides changing the first paragraph. */
  other: (t: string) => string;
  /** A's saves over the conflict, in order. */
  saves: ((t: string) => string)[];
  /** How many lines of the shown text read exactly this, after the last save. */
  lines: Record<string, number>;
};

const putBack = (t: string) => (t.includes("Third paragraph.") ? t : t.replace("Fourth paragraph.", "Third paragraph.\n\nFourth paragraph."));
const second = (word: string) => (t: string) => t.replace("Second paragraph.", `Second paragraph. ${word}`);
const lastOf = (line: string, to: string) => (t: string) => `${t.slice(0, t.lastIndexOf(line))}${to}${t.slice(t.lastIndexOf(line) + line.length)}`;
const dropThird = (t: string) => t.replace("Third paragraph.\n\n", "");

const HISTORIES: History[] = [
  { name: "a paragraph the other side removed, put back", other: dropThird, saves: [putBack, second("a1x")], lines: { "Third paragraph.": 1 } },
  { name: "another paragraph saved first, then the removed one put back", other: dropThird, saves: [second("a1x"), putBack, second("a2x")], lines: { "Third paragraph.": 1 } },
  {
    name: "a task line the other side added again, changed", start: (t) => `${t}\n- [ ] milk\n`, other: (t) => `${t}- [ ] milk\n`,
    saves: [lastOf("- [ ] milk", "- [ ] milk 2L"), second("a1x")], lines: { "- [ ] milk": 1, "- [ ] milk 2L": 1 },
  },
  {
    name: "a paragraph the other side added again, changed", start: (t) => `${t}\nBuy milk.\n`, other: (t) => `${t}\nBuy milk.\n`,
    saves: [lastOf("Buy milk.", "Buy milk. Two litres."), second("a1x")], lines: { "Buy milk.": 1, "Buy milk. Two litres.": 1 },
  },
  {
    name: "another paragraph saved first, then the added line changed", start: (t) => `${t}\n- [ ] milk\n`, other: (t) => `${t}- [ ] milk\n`,
    saves: [second("a1x"), lastOf("- [ ] milk", "- [ ] milk 2L"), second("a2x")], lines: { "- [ ] milk": 1, "- [ ] milk 2L": 1 },
  },
];

/** Both sides change the first paragraph, B besides does `other`, and they hear each other: A's screen shows a conflict. */
async function parted(h: History): Promise<{ peers: [Peer, Peer]; id: string }> {
  const { peers, id } = await mergeWorld(open, 2);
  const [a, b] = peers as [Peer, Peer];
  if (h.start) { await savedFrom(a, id, h.start); await exchange(a, b); }
  // A saves last, so A's words are the ones the conflict shows, with B's other change merged in
  await savedFrom(b, id, (t) => h.other(t.replace("First paragraph.", "First section.")));
  await savedFrom(a, id, (t) => t.replace("First paragraph.", "Opening."));
  await exchange(a, b);
  await exchange(b, a);
  expect(await kindOn(a, id)).toBe("conflict");
  return { peers: [a, b], id };
}
const count = (text: string, line: string) => text.split("\n").filter((l) => l === line).length;
/** The entry of note_body_edits.parent_keys that says a record is incomplete (spine/bodyParents.ts). */
const INCOMPLETE_HOLD = `b:${"0".repeat(64)}`;
/** Whether the record of the newest version of the note's body on `p` says it is incomplete, so no automatic merge believes it. */
const lastIsIncomplete = (p: Peer, id: string) => on(p, async () => (await q<{ marked: boolean }>(
  `SELECT $2 = ANY(e.parent_keys) AS marked FROM note_body_edits e JOIN note_versions v ON v.note_id = e.note_id AND v.version_key = e.version_key AND v.unit = 'body'
    WHERE e.note_id = $1 ORDER BY v.clock_wall DESC, v.clock_counter DESC LIMIT 1`, [id, INCOMPLETE_HOLD])).rows[0]!.marked);

describe.skipIf(!isTestDatabase())("a save that carries part of a version it leaves standing records it as incomplete", () => {
  it.each(HISTORIES)("by paragraphs: $name, nothing is lost or doubled", async (h) => {
    const { peers, id } = await parted(h);
    const [a] = peers;
    for (const [i, change] of h.saves.entries()) {
      const sent = change(await loaded(a, id));
      await savedFrom(a, id, change);
      expect(await loaded(a, id), `save ${i + 1}: the screen shows what was sent`).toBe(sent);
    }
    await exchangeAll(peers);
    for (const p of peers) {
      const text = await loaded(p, id);
      for (const [line, n] of Object.entries(h.lines)) expect(count(text, line), `${p.name}: ${line}\n${text}`).toBe(n);
    }
  }, 600_000);

  it.each(HISTORIES)("back to lines: $name, the save over the conflict records an incomplete record", async (h) => {
    merge.on = false;
    const { peers, id } = await parted(h);
    const [a] = peers;
    await savedFrom(a, id, h.saves[0]!);
    expect(await lastIsIncomplete(a, id)).toBe(true);
  }, 600_000);

  // Each save ends the version it was made over and leaves the other standing; the two saves have one text, so hearing the second changes nothing the note
  // holds, but its versions are written again, and the stored view goes with them (NOTE_MERGE_SEED=1383059718 of noteMergeNodes).
  it("the same text saved on both devices while a version is left standing: each still shows what waits for a decision", async () => {
    const { peers: [a, b], id } = await parted(HISTORIES[0]!);
    for (const p of [a, b]) await savedFrom(p, id, putBack);
    const waits = await kindOn(a, id);
    expect(waits).not.toBe("single");
    await exchange(b, a);
    expect(await kindOn(a, id)).toBe(waits);
    await exchange(a, b);
    expect(await kindOn(b, id)).toBe(waits);
    expect(await loaded(b, id)).toBe(await loaded(a, id));
  }, 600_000);
});
