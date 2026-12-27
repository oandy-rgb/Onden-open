// The paragraph merge switched ON, through the real write routes and change bundles (services/noteMerge; eg-walker-step3-2026-12-24): whatever order
// nodes hear from each other in, those holding the same heads show the same text and the same conflicts. Each node is a database of its own.
// Replay a red run: NOTE_MERGE_SEED=<n>.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { readHave } from "../spine/stampedBundle.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { receiveChangeBundle, resumeChangeBundles } from "../spine/stampedImport.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { makeRng, type Rng } from "./helpers/distSim/rng.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { fixedCase, seedFrom } from "./helpers/propsConfig.js";
import { MERGE_NOTE_TEXT, kindOn, loaded, on, saidOn, savedFrom, exchangeAll, views, mergeWorld } from "./helpers/noteMergeWorld.js";
import { exchange, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const build = vi.hoisted(() => ({ rule: 5 }));
vi.mock("../services/eventLog/bodyMerge.js", async (original) => ({
  ...(await original<typeof import("../services/eventLog/bodyMerge.js")>()), get CURRENT_BODY_MERGE_RULE() { return build.rule; },
}));
vi.mock("../services/noteMerge/switches.js", () => ({ PARAGRAPH_MERGE_RULE: 5, SAVE_MERGES_BY_PARAGRAPH: true }));

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { build.rule = 5; for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** One save: a new word into a paragraph, or a new paragraph of its own. Nothing is ever deleted, so every word must survive or be said. */
const edit = (rng: Rng, word: string) => (text: string) => {
  const parts = text.trimEnd().split("\n\n");
  const i = rng.int(parts.length);
  if (rng.chance(0.7)) parts[i] = rng.chance(0.5) ? `${word} ${parts[i]}` : `${parts[i]} ${word}`;
  else parts.splice(i, 0, word);
  return parts.join("\n\n") + "\n";
};

const LINE = "- [ ] milk";
const BASE_PARAGRAPHS = ["First paragraph.", "Second paragraph.", "Third paragraph.", "Fourth paragraph."];
/** One save that may also take away: a word, a whole paragraph gone, a removed one typed back, another copy of a line already there, or one copy changed.
 *  `gone` collects the words a save removed; `copies` counts the lines ever typed that read like `LINE`. */
const rewrite = (rng: Rng, word: string, typed: readonly string[], gone: Set<string>, copies: { n: number }) => (text: string) => {
  const parts = text.trimEnd().split("\n\n");
  const roll = rng.next(), i = rng.int(parts.length);
  const missing = BASE_PARAGRAPHS.filter((p) => !text.includes(p));
  if (roll < 0.15 && parts.length > 2) {
    for (const w of typed) if (parts[i]!.includes(w)) gone.add(w);
    parts.splice(i, 1);
  } else if (roll < 0.3 && missing.length > 0) parts.splice(i, 0, rng.pick(missing));
  else if (roll < 0.45) { parts.push(LINE); copies.n++; }
  else if (roll < 0.65 && parts.some((p) => p.split("\n").includes(LINE))) {
    const at = parts.map((p) => p.split("\n").includes(LINE)).lastIndexOf(true);
    parts[at] = parts[at]!.replace(LINE, `${LINE} ${word}`);
    return parts.join("\n\n") + "\n";
  } else {
    parts[i] = rng.chance(0.5) ? `${word} ${parts[i]}` : `${parts[i]} ${word}`;
    return parts.join("\n\n") + "\n";
  }
  return parts.join("\n\n") + "\n";
};

describe.skipIf(!isTestDatabase())("the paragraph merge switched on", () => {
  it("two saves on each side, which the line merge leaves unmerged: merged, the same on both", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "First, by A."));
    await savedFrom(a, id, (t) => t.replace("First, by A.", "First, by A, twice."));
    await savedFrom(b, id, (t) => t.replace("Third paragraph.", "Third, by B."));
    await savedFrom(b, id, (t) => t.replace("Third, by B.", "Third, by B, twice."));
    await exchange(b, a);
    await exchange(a, b);
    const want = { text: MERGE_NOTE_TEXT.replace("First paragraph.", "First, by A, twice.").replace("Third paragraph.", "Third, by B, twice."), kind: "merged" };
    expect(await views(peers, id)).toEqual([want, want]);
  }, 600_000);

  it("the merged text is one the received versions hold: taken at once (on PostgreSQL the bundle would wait for its own transaction)", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "First, new.").replace("Third paragraph.", "Third, new."));
    // two saves later, so that text is a version only and not also the base of A's newest one (bases are stored before)
    await savedFrom(a, id, (t) => t.replace("First, new.", "First, newer.").replace("Third, new.", "Third paragraph."));
    await savedFrom(a, id, (t) => t.replace("First, newer.", "First, new."));
    await savedFrom(b, id, (t) => t.replace("Third paragraph.", "Third, new."));
    await exchange(a, b);
    await exchange(b, a);
    const want = { text: MERGE_NOTE_TEXT.replace("First paragraph.", "First, new.").replace("Third paragraph.", "Third, new."), kind: "merged" };
    expect(await views(peers, id)).toEqual([want, want]);
  }, 600_000);

  it("an edit record missing: the view is what it was before (the newer side, a decision asked), and merges once the record is there", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "First, by A."));
    await savedFrom(a, id, (t) => t.replace("First, by A.", "First, by A, twice."));
    await savedFrom(b, id, (t) => t.replace("Third paragraph.", "Third, by B."));
    const lost = await on(b, async () => (await q<{ row: unknown }>(
      `DELETE FROM note_body_edits e WHERE note_id = $1 AND version_key = (SELECT max(version_key) FROM note_body_edits WHERE note_id = $1) RETURNING to_jsonb(e) AS row`, [id])).rows[0]!.row);
    await exchange(a, b);
    expect(await kindOn(b, id)).toBe("needs-decision");
    await on(b, () => q(`INSERT INTO note_body_edits SELECT * FROM jsonb_populate_record(NULL::note_body_edits, $1::jsonb)`, [JSON.stringify(lost)]));
    await on(b, async () => (await import("../services/shownBody.js")).refreshShownBodies(b.ws, [id]));
    expect(await kindOn(b, id)).toBe("merged");
    await exchange(b, a);
    const [onA, onB] = await views(peers, id);
    expect(onA).toEqual(onB);
  }, 600_000);

  it("a save made from an older text: the same paragraph is a conflict and kept in the inbox, others are merged", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a] = peers as [Peer, Peer];
    const old = await loaded(a, id);
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "Well, first paragraph.").replace("Second paragraph.", "Second, held."));
    await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: old.replace("First paragraph.", "First paragraph, sent.").replace("Third paragraph.", "Third, sent."), base_markdown: old }));
    expect(await loaded(a, id)).toBe("First paragraph, sent.\n\nSecond, held.\n\nThird, sent.\n\nFourth paragraph.\n");
    expect(await saidOn(a, id)).toContain("Well, first paragraph.");
  }, 600_000);

  it("three versions, two of which share a later one: not merged from the one all three share, which would add a paragraph twice", async () => {
    const { peers, id } = await mergeWorld(open, 3);
    const [a, b, c] = peers as [Peer, Peer, Peer];
    await savedFrom(c, id, (t) => t.replace("First paragraph.", "First, by C."));
    await savedFrom(a, id, (t) => t.replace("Third paragraph.", "Added-by-A\n\nThird paragraph."));
    await exchange(a, b);
    await savedFrom(b, id, (t) => t.replace("Fourth paragraph.", "Fourth, by B."));
    await savedFrom(a, id, (t) => t.replace("Added-by-A", "Then Added-by-A"));
    await exchange(a, c);
    await exchange(b, c);
    expect((await loaded(c, id)).split("Added-by-A").length, await loaded(c, id)).toBeLessThanOrEqual(2);
  }, 600_000);

  it("rule 6: one side moves a paragraph, the other edits it: merged where it was moved to, the same on both", async () => {
    build.rule = 6;
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("\n\nFourth paragraph.", "").replace("First paragraph.", "Fourth paragraph.\n\nFirst paragraph."));
    await savedFrom(b, id, (t) => t.replace("Fourth paragraph.", "Fourth paragraph, by B."));
    await exchange(a, b);
    await exchange(b, a);
    const moved = "Fourth paragraph, by B.\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";
    expect(MERGE_NOTE_TEXT).toBe("First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n\nFourth paragraph.\n");
    expect(await views(peers, id)).toEqual([{ text: moved, kind: "merged" }, { text: moved, kind: "merged" }]);
  }, 600_000);

  it("one paragraph on both: a conflict shown, the newer side's paragraph, the rest merged", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "Opening paragraph.").replace("Third paragraph.", "Third, by A."));
    await savedFrom(b, id, (t) => t.replace("First paragraph.", "First section."));
    await exchange(a, b);
    await exchange(b, a);
    const want = { text: MERGE_NOTE_TEXT.replace("First paragraph.", "First section.").replace("Third paragraph.", "Third, by A."), kind: "conflict" };
    expect(await views(peers, id)).toEqual([want, want]);
  }, 600_000);

  it("the versions come after the rows (a bundle taken in pieces): the view is worked out again once they are in", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    for (let i = 0; i < 3; i++) await on(a, () => a.call("POST", "/api/nodes", { title: `Other ${i}`, markdown: "x", space_id: a.space }));
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "First, by A."));
    await savedFrom(a, id, (t) => t.replace("First, by A.", "First, by A, twice."));
    await savedFrom(b, id, (t) => t.replace("Third paragraph.", "Third, by B."));
    await savedFrom(b, id, (t) => t.replace("Third, by B.", "Third, by B, twice."));
    const have = await on(b, () => readHave(b.ws));
    const pages = JSON.parse(JSON.stringify(await on(a, () => readChangeBundle(a.owner, a.ws, have, { realign: [], to: null, before: null })))) as Awaited<ReturnType<typeof readChangeBundle>>;
    class Killed extends Error {}
    await on(b, () => receiveChangeBundle(b.ws, pages, { limits: { rows: 1, bytes: 4 * 1024 * 1024 }, afterSegment: async () => { throw new Killed("cut"); } }))
      .catch((e) => { if (!(e instanceof Killed)) throw e; });
    await on(b, () => resumeChangeBundles({ startup: true }));
    await exchange(b, a);
    const [onA, onB] = await views(peers, id);
    expect(onB).toEqual(onA);
    expect(onA!.kind).toBe("merged");
  }, 600_000);

  // The writer's text won the whole save: it holds everything the server held, so the save stores what was sent. It still was a server merge. A node that
  // had the server's text and took the added paragraph out must not see it come back from a merge over the writer's older base.
  for (const [where, fromOther, old] of [
    ["the server's text came from another device", true, false],
    ["written on the server, recorded before the row said so", false, true],
  ] as const) {
    it(`a save the writer's text won whole, then a delete elsewhere: the paragraph does not come back by itself (${where})`, async () => {
      const { peers, id } = await mergeWorld(open, 2);
      const [a, b] = peers as [Peer, Peer];
      const before = await loaded(a, id);
      const author = fromOther ? b : a;
      await savedFrom(author, id, (t) => `${t.trimEnd()}\n\nAdded paragraph.\n`);
      await exchange(author, fromOther ? a : b);
      await savedFrom(b, id, (t) => t.replace("\n\nAdded paragraph.", "").replace("Fourth paragraph.", "Fourth, elsewhere."));
      // sent from the older text, and already holding what the server added: stored as sent
      const sent = `${before.trimEnd().replace("Third paragraph.", "Third, by the writer.")}\n\nAdded paragraph.\n`;
      await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: sent, base_markdown: before }));
      expect(await loaded(a, id)).toBe(sent);
      // a record made before the fix says `exact` and names one parent, as if the writer had never been merged
      if (old) await on(a, () => q(`UPDATE note_body_edits SET lands = 'exact', parent_keys = parent_keys[1:1] WHERE note_id = $1 AND (lands = 'merged' OR cardinality(parent_keys) > 1)`, [id]));
      await exchange(a, b);
      await exchange(b, a);
      const [onA, onB] = await views(peers, id);
      expect(onB).toEqual(onA);
      // never the added paragraph back without a word. A record that names what the server held (spine/bodyParents.ts) merges it right; an old one cannot
      // say, so the note asks
      expect(onA).toEqual(old ? expect.objectContaining({ kind: "needs-decision" })
        : { kind: "merged", text: "First paragraph.\n\nSecond paragraph.\n\nThird, by the writer.\n\nFourth, elsewhere.\n" });
    }, 600_000);
  }

  // Three heads and one base for all of them is not enough when two share later history: what both got from there is one paragraph, not two additions.
  it("three heads, two of which share a paragraph one of them changed afterwards: not shown twice", async () => {
    const { peers, id } = await mergeWorld(open, 3);
    const [a, b, c] = peers as [Peer, Peer, Peer];
    await savedFrom(c, id, (t) => t.replace("Fourth paragraph.", "Fourth, by C."));
    await savedFrom(c, id, (t) => t.replace("Fourth, by C.", "Fourth, by C, twice."));
    await savedFrom(a, id, (t) => t.replace("Third paragraph.", "Third paragraph.\n\nShared."));
    await exchange(a, b);
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "First, by A."));
    await savedFrom(b, id, (t) => t.replace("Shared.", "Shared, then changed."));
    await exchangeAll(peers);
    const seen = await views(peers, id);
    for (const view of seen) expect(view).toEqual(seen[0]);
    expect(seen[0]!.text.split("Shared").length - 1, seen[0]!.text).toBe(1);
  }, 600_000);

  /** Histories that once lost a typed word (a save over a view that asked for a decision ended the version it did not show) or were reported for it. The
   *  last three show a word twice if a save claims to hold the versions it ended while its text carries part of one it left standing. */
  const REPLAYED = [213738633, 1068459831, 338915907, 2040550477, 1502860161, 1893619882, 787702933, 2121169717, 982573037, 2004157525, 90210317, 55667788, 7100004]
    .map((seed) => fixedCase(seed, "a history that once lost a word nobody was told about"));

  async function everyWordShownOrSaid(seed: number): Promise<void> {
    const kinds: Record<string, number> = {};
    for (const [round, count] of [2, 3, 4].entries()) {
      for (const n of open.splice(0)) await n.close();
      const rng = makeRng(seed + round);
      const { peers, id } = await mergeWorld(open, count);
      const typed: string[] = [];
      for (let step = 0; step < 6 * count; step++) {
        const p = rng.pick(peers);
        if (rng.chance(0.55)) {
          const word = `${p.name}w${step}x`;
          await savedFrom(p, id, edit(rng, word));
          typed.push(word);
        } else await exchange(p, rng.pick(peers.filter((x) => x !== p)));
      }
      await exchangeAll(peers);
      const seen = await views(peers, id);
      const where = `NOTE_MERGE_SEED=${seed} round ${round} (${count} nodes)`;
      for (const view of seen) expect(view, where).toEqual(seen[0]);
      const kind = seen[0]!.kind;
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      // every word typed is shown, or a conflict says so: the view's (its heads and their versions hold it) or a save's event
      const said = (await Promise.all(peers.map((p) => saidOn(p, id)))).join("");
      const missing = typed.filter((w) => !seen[0]!.text.includes(w) && !said.includes(w));
      // needs-decision stays possible (the fallback): a save that holds part of a version it left standing records no second parent
      if (kind === "merged" || kind === "single") expect(missing, `${where}\n${seen[0]!.text}`).toEqual([]);
      for (const w of typed) expect(seen[0]!.text.split(w).length, `${where}: ${w} twice`).toBeLessThanOrEqual(2);
    }
    console.log(`[note-merge] NOTE_MERGE_SEED=${seed} view kinds: ${JSON.stringify(kinds)}`);
  }

  it("random histories on two to four nodes, heard in random order: one text, one kind of view, every word shown or said",
    () => everyWordShownOrSaid(seedFrom("NOTE_MERGE_SEED")), 900_000);

  it.each(REPLAYED)("the history of seed %i again: every word shown or said", (seed) => everyWordShownOrSaid(seed), 900_000);

  async function takingAwayToo(seed: number): Promise<void> {
    for (const [round, count] of [2, 3, 4].entries()) {
      for (const n of open.splice(0)) await n.close();
      const rng = makeRng(seed + 200 + round);
      const { peers, id } = await mergeWorld(open, count);
      const typed: string[] = [];
      const gone = new Set<string>(), copies = { n: 1 };
      await savedFrom(peers[0]!, id, (t) => `${t}\n${LINE}\n`);
      await exchangeAll(peers);
      for (let step = 0; step < 6 * count; step++) {
        const p = rng.pick(peers);
        if (rng.chance(0.6)) {
          const word = `${p.name}w${step}x`;
          let used = false;
          await savedFrom(p, id, (t) => { const after = rewrite(rng, word, typed, gone, copies)(t); used = after.includes(word); return after; });
          if (used) typed.push(word);
        } else await exchange(p, rng.pick(peers.filter((x) => x !== p)));
      }
      await exchangeAll(peers);
      const seen = await views(peers, id);
      const where = `NOTE_MERGE_SEED=${seed} round ${round} (${count} nodes)`;
      for (const view of seen) expect(view, where).toEqual(seen[0]);
      const { text, kind } = seen[0]!;
      const said = (await Promise.all(peers.map((p) => saidOn(p, id)))).join("");
      const missing = typed.filter((w) => !gone.has(w) && !text.includes(w) && !said.includes(w));
      if (kind === "merged" || kind === "single") expect(missing, `${where}\n${text}`).toEqual([]);
      for (const w of typed) expect(text.split(w).length, `${where}: ${w} twice\n${text}`).toBeLessThanOrEqual(2);
      expect(text.split("\n").filter((l) => l.startsWith(LINE)).length, `${where}: more lines like "${LINE}" than were typed\n${text}`).toBeLessThanOrEqual(copies.n);
    }
  }

  it("random histories that also remove paragraphs, type them back and type a line already there: nothing lost, no line more than was typed",
    () => takingAwayToo(seedFrom("NOTE_MERGE_SEED")), 900_000);

  it.each([31003, 90210317, 55667788].map((seed) => fixedCase(seed, "a history with removals and repeated lines")))("the removing history of seed %i again", (seed) => takingAwayToo(seed), 900_000);

  it("two to four nodes that write apart and then hear each other in random order: always merged or a shown conflict, the same everywhere", async () => {
    const seed = seedFrom("NOTE_MERGE_SEED");
    for (const [round, count] of [2, 3, 4].entries()) {
      for (const n of open.splice(0)) await n.close();
      const rng = makeRng(seed + 100 + round);
      const { peers, id } = await mergeWorld(open, count);
      const typed: string[] = [];
      for (const p of peers) {
        for (let k = 0, saves = 1 + rng.int(3); k < saves; k++) {
          const word = `${p.name}${k}x`;
          await savedFrom(p, id, edit(rng, word));
          typed.push(word);
        }
      }
      for (let step = 0; step < 4 * count; step++) {
        const from = rng.pick(peers);
        await exchange(from, rng.pick(peers.filter((x) => x !== from)));
      }
      await exchangeAll(peers);
      const seen = await views(peers, id);
      const where = `NOTE_MERGE_SEED=${seed} round ${round} (${count} nodes)`;
      for (const view of seen) expect(view, where).toEqual(seen[0]);
      expect(["merged", "conflict"], where).toContain(seen[0]!.kind);
      if (seen[0]!.kind === "merged") expect(typed.filter((w) => !seen[0]!.text.includes(w)), `${where}\n${seen[0]!.text}`).toEqual([]);
      for (const w of typed) expect(seen[0]!.text.split(w).length, `${where}: ${w} twice`).toBeLessThanOrEqual(2);
    }
  }, 900_000);
});
