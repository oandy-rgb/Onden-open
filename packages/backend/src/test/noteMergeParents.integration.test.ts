// The change record keeps both sides of a merge (services/bodyLineage.ts, spine/bodyParents.ts), so a note that splits again after a merge is still merged:
// the paragraph merge switched on, through the real write routes and change bundles. Each node is a database of its own. Every writer here keeps to a
// paragraph of its own, so there is never a true conflict: whatever is typed must be shown, once, on every node. Replay a red run: NOTE_PARENTS_SEED=<n>.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import { receiveChangeBundle, resumeChangeBundles } from "../spine/stampedImport.js";
import { keepShownVersion, listNoteConflicts } from "../services/noteConflicts.js";
import { refreshShownBodies } from "../services/shownBody.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { makeRng, type Rng } from "./helpers/distSim/rng.js";
import { kindOn, loaded, on, savedFrom, exchangeAll, views, mergeWorld } from "./helpers/noteMergeWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedFrom } from "./helpers/propsConfig.js";
import { bundleFor, exchange, resendAll, take, type Peer, settleOver, everyPair } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

/** A node on a build without the second parent: while it works, a save records one parent. What it receives loses `seenParents` (an earlier build ignores
 *  the key), so it has none to send. */
const earlier = vi.hoisted(() => ({ build: false }));
/** How many merges of paragraphs were worked out: the measure of a view's cost. */
const composed = vi.hoisted(() => ({ n: 0 }));
vi.mock("../services/noteMerge/compose.js", async (original) => {
  const real = await original<typeof import("../services/noteMerge/compose.js")>();
  return { composeParagraphs: (...args: Parameters<typeof real.composeParagraphs>) => { composed.n++; return real.composeParagraphs(...args); } };
});

vi.mock("../services/eventLog/bodyMerge.js", async (original) => ({
  ...(await original<typeof import("../services/eventLog/bodyMerge.js")>()), CURRENT_BODY_MERGE_RULE: 5,
}));
vi.mock("../services/noteMerge/switches.js", () => ({ PARAGRAPH_MERGE_RULE: 5, SAVE_MERGES_BY_PARAGRAPH: true }));
vi.mock("../services/bodyLineage.js", async (original) => {
  const real = await original<typeof import("../services/bodyLineage.js")>();
  const nothing = () => Promise.resolve(undefined);
  return { ...real, watchHeldVersions: (...args: Parameters<typeof real.watchHeldVersions>) => (earlier.build ? Promise.resolve(nothing) : real.watchHeldVersions(...args)) };
});

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { earlier.build = false; for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const PARAGRAPHS = ["First", "Second", "Third", "Fourth"];
/** A save that adds `word` to the end of the writer's own paragraph. */
const add = (p: Peer, id: string, word: string) =>
  savedFrom(p, id, (t) => t.replace(new RegExp(`(${PARAGRAPHS["ABCD".indexOf(p.name)]} paragraph\\.[^\\n]*)`), `$1 ${word}`));
/** Every node shows the same merged text, holding every word once. */
async function expectAllShown(peers: Peer[], id: string, words: string[], where = ""): Promise<void> {
  const seen = await views(peers, id);
  for (const view of seen) expect(view, where).toEqual(seen[0]);
  expect(["merged", "single"], `${where}\n${seen[0]!.text}`).toContain(seen[0]!.kind);
  for (const w of words) expect(seen[0]!.text.split(w).length, `${where}: ${w}\n${seen[0]!.text}`).toBe(2);
}
const both = async (a: Peer, b: Peer) => { await exchange(a, b); await exchange(b, a); };
const parentsOn = (p: Peer, id: string) => on(p, async () => (await q<{ n: number }>(
  `SELECT count(*)::int AS n FROM note_body_edits WHERE note_id = $1 AND cardinality(parent_keys) > 1`, [id])).rows[0]!.n);

describe.skipIf(!isTestDatabase())("the change record keeps both parents of a merge", () => {
  it("merged, then split again, three times in a row: merged each time", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await add(a, id, "a0x");
    await add(b, id, "b0x");
    await both(a, b);
    const words = ["a0x", "b0x"];
    for (let round = 1; round <= 3; round++) {
      // both write over the merged text they show, without hearing each other: A twice, B once
      await add(a, id, `a${round}x`);
      await add(a, id, `a${round}y`);
      await add(b, id, `b${round}x`);
      words.push(`a${round}x`, `a${round}y`, `b${round}x`);
      await both(a, b);
      await expectAllShown(peers, id, words, `round ${round}`);
    }
  }, 900_000);

  it("one side has not heard of the merge and keeps writing from its own version", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await add(a, id, "a0x");
    await add(b, id, "b0x");
    await exchange(b, a); // only A merges
    await add(a, id, "a1x");
    await add(a, id, "a1y");
    await add(b, id, "b1x");
    await both(a, b);
    await expectAllShown(peers, id, ["a0x", "b0x", "a1x", "a1y", "b1x"]);
  }, 600_000);

  it("a save the server merged with newer text is a parent too: split after it, still merged", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    const old = await loaded(a, id);
    await add(a, id, "a0x");
    await exchange(a, b); // B holds what the server held, and never sees the merge below before it writes
    await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: old.replace("Third paragraph.", "Third paragraph. late"), base_markdown: old }));
    await add(a, id, "a1x");
    await add(b, id, "b1x");
    await add(b, id, "b1y");
    await both(a, b);
    await expectAllShown(peers, id, ["a0x", "late", "a1x", "b1x", "b1y"]);
  }, 600_000);

  it("a person keeps the shown text of a conflict: that stands for the side left out too, so a node still writing from it does not bring the conflict back", async () => {
    const { peers, id } = await mergeWorld(open, 3);
    const [a, b, c] = peers as [Peer, Peer, Peer];
    // the side left out changed another paragraph too, so what is kept is a text of its own (the next test keeps the newer head as it is)
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "Opening paragraph.").replace("Fourth paragraph.", "Fourth paragraph. a0x"));
    await exchange(a, c); // C goes on from the side that will be left out
    await savedFrom(b, id, (t) => t.replace("First paragraph.", "First section."));
    await exchange(b, a);
    expect(await kindOn(a, id)).toBe("conflict");
    const [listed] = await on(a, () => listNoteConflicts(a.owner, a.ws));
    await on(a, () => keepShownVersion(a.owner, a.ws, id, listed!.shown));
    // the event names the text the choice stored: what a replay of its attribute derivation reads (services/dispatcherQueue.ts)
    const saved = await on(a, async () => (await q<{ content: string }>(
      `SELECT b.content FROM domain_events e JOIN blobs b ON b.hash = e.payload->>'body_hash' WHERE e.event_type = 'NODE_VERSION_CHOSEN' AND e.target_id = $1`, [id])).rows);
    expect(saved).toEqual([{ content: await loaded(a, id) }]);
    await savedFrom(a, id, (t) => t.replace("Second paragraph.", "Second paragraph. a1x"));
    await add(c, id, "c1x");
    await exchangeAll(peers);
    await expectAllShown(peers, id, ["a0x", "a1x", "c1x", "First section."]);
    expect(await loaded(c, id)).not.toContain("Opening paragraph.");
  }, 600_000);

  it("a person keeps the newer version as it is: a paragraph the other version had removed is theirs to keep, and is not lost when that version goes on", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(b, id, (t) => t.replace("\n\nFourth paragraph.", "").replace("Second paragraph.", "Second, by B."));
    await savedFrom(a, id, (t) => t.replace("Second paragraph.", "Second, by A."));
    // A's record says it may hold more than it names (typed over a view of two versions), and its write names no base: the view may not merge it, a choice may read it
    await on(a, () => q(`UPDATE note_body_edits SET parent_keys = ARRAY[parent_keys[1], parent_keys[1], 'b:' || repeat('0', 64)] WHERE note_id = $1`, [id]));
    await on(a, () => q(`UPDATE sync_stamps SET meta = NULL WHERE row_key = $1 AND table_name = 'content_nodes' AND field = 'body'`, [id]));
    await exchange(b, a);
    expect(await kindOn(a, id)).toBe("needs-decision");
    const view = (await on(a, () => a.call("GET", `/api/sync/conflicts/${id}`))) as { token: string };
    await on(a, () => a.call("POST", `/api/sync/conflicts/${id}/resolve`, { token: view.token, choice: "keep" }));
    // A goes on as the editor does, naming the version it has open; B goes on from the version A chose over
    const shown = (await on(a, () => a.call("GET", `/api/nodes/${id}`))) as { markdown: string; body_version: string };
    expect(shown.markdown).toContain("Fourth paragraph.");
    await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { markdown: shown.markdown.replace("First paragraph.", "First paragraph. a1x"), base_markdown: shown.markdown, based_on_version: shown.body_version }));
    await savedFrom(b, id, (t) => t.replace("Third paragraph.", "Third paragraph. b1x"));
    await both(a, b);
    for (const p of peers) {
      const now = (await on(p, () => p.call("GET", `/api/sync/conflicts/${id}`))) as { current: { text: string }; versions: Array<{ text: string | null }> };
      const onScreen = [now.current.text, ...now.versions.map((v) => v.text ?? "")].join("\n");
      for (const words of ["Fourth paragraph.", "a1x", "b1x", "Second, by A."]) expect(onScreen, `${p.name}: ${words}`).toContain(words);
    }
  }, 600_000);

  it("a bundle twice, and a process that dies while taking one: the same record, merged", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await add(a, id, "a0x");
    await add(b, id, "b0x");
    await both(a, b);
    await add(a, id, "a1x");
    await add(a, id, "a1y");
    await add(b, id, "b1x");
    const bundle = await bundleFor(a, b);
    class Killed extends Error {}
    for (let cut = 0; cut < 3; cut++) {
      let left = cut;
      await on(b, () => receiveChangeBundle(b.ws, [{ ...bundle, page: 1, pages: 1 }], { limits: { rows: 1, bytes: 4 * 1024 * 1024 }, afterSegment: async () => { if (left-- === 0) throw new Killed("cut"); } }))
        .catch((e) => { if (!(e instanceof Killed)) throw e; });
      await on(b, () => resumeChangeBundles({ startup: true }));
    }
    await take(b, bundle);
    await take(b, bundle);
    await both(a, b);
    await expectAllShown(peers, id, ["a0x", "b0x", "a1x", "a1y", "b1x"]);
    expect(await parentsOn(b, id)).toBe(await parentsOn(a, id));
  }, 900_000);

  it("on the wire: an edit is in the form an earlier build takes, the other parents beside it; a node that joins by snapshot gets them", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await add(a, id, "a0x");
    await add(b, id, "b0x");
    await both(a, b);
    await add(a, id, "a1x");
    const bundle = await bundleFor(a, b);
    const edits = bundle.history.flatMap((i) => (i.kind === "version" && i.version.edit ? [i.version.edit] : []));
    expect(edits.map((e) => e.parents.length)).toEqual(edits.map(() => 1));
    expect(bundle.seenParents).toHaveLength(1);
    expect(bundle.seenParents![0]!.parents).toHaveLength(2);
    await expect(take(b, { ...bundle, seenParents: [{ noteId: id, key: "nonsense", parents: [] }] })).rejects.toMatchObject({ code: "bundle_history_shape" });
    await take(b, bundle);
    expect(await parentsOn(b, id)).toBe(1);
    // the same version again with other parents: two copies of one node, refused like two edits of one version
    const other = { ...bundle.seenParents![0]!, parents: [`g:${"0".repeat(64)}`] };
    await expect(take(b, { ...bundle, seenParents: [other] })).rejects.toMatchObject({ code: "bundle_history_clash" });
  }, 600_000);

  it("old and new builds together: an old one records and keeps one parent, takes everything, and no view loses or doubles a word", async () => {
    const { peers, id } = await mergeWorld(open, 3);
    const [a, b, old] = peers as [Peer, Peer, Peer];
    const send = async (from: Peer, to: Peer) => {
      const bundle = await bundleFor(from, to);
      if (to === old) delete bundle.seenParents;
      return take(to, bundle);
    };
    const asBuild = async (p: Peer, fn: () => Promise<unknown>) => { earlier.build = p === old; await fn(); earlier.build = false; };
    await add(a, id, "a0x");
    await add(b, id, "b0x");
    await add(old, id, "c0x");
    for (const from of peers) for (const to of peers) if (from !== to) await send(from, to);
    for (const p of [a, b, old]) await asBuild(p, () => add(p, id, `${p.name.toLowerCase()}1x`));
    await settleOver(everyPair(peers), { send });
    expect(await parentsOn(old, id)).toBe(0);
    const words = ["a0x", "b0x", "c0x", "a1x", "b1x", "c1x"];
    for (const view of await views(peers, id)) {
      // the old node may not find a common version (as before this change); a merged view is always whole
      if (view.kind === "merged") for (const w of words) expect(view.text.split(w).length, `${w}\n${view.text}`).toBe(2);
      else expect(view.kind).toBe("needs-decision");
    }
    // a save over what it shows ends the split, and every node shows the same
    await asBuild(a, () => add(a, id, "a2x"));
    await settleOver(everyPair(peers), { send });
    const after = await views(peers, id);
    for (const view of after) expect(view).toEqual(after[0]);
    // upgraded later: ordinary exchanges do not send a version again, so it has the parents only of what it is sent from now on, or by a full resend
    await resendAll(a, old);
    await resendAll(b, old);
    expect(await parentsOn(old, id)).toBe(await parentsOn(a, id));
  }, 900_000);

  /** Everything a node holds about the note that another node holding the same writes must hold too. */
  const held = (p: Peer, id: string) => on(p, async () => ({
    versions: (await q<{ k: string }>(`SELECT version_key AS k FROM note_versions WHERE note_id = $1 AND unit = 'body' ORDER BY 1`, [id])).rows.map((r) => r.k),
    parents: (await q<{ k: string; p: string[] }>(`SELECT version_key AS k, parent_keys AS p FROM note_body_edits WHERE note_id = $1 ORDER BY 1`, [id])).rows,
  }));
  /** Same view and record everywhere, and exchanging again changes neither. */
  async function expectSettled(peers: Peer[], id: string) {
    await exchangeAll(peers);
    const seen = await views(peers, id);
    const records = await Promise.all(peers.map((p) => held(p, id)));
    for (const view of seen) expect(view).toEqual(seen[0]);
    for (const record of records) expect(record).toEqual(records[0]);
    await exchangeAll(peers);
    expect(await views(peers, id)).toEqual(seen);
    expect(await Promise.all(peers.map((p) => held(p, id)))).toEqual(records);
    return { view: seen[0]!, record: records[0]! };
  }

  it.each([
    { name: "three change one paragraph", c: (t: string) => t.replace("First paragraph.", "First, by C."), kind: "conflict" },
    { name: "one changes a sentence another removes", c: (t: string) => t.replace("First paragraph.\n\n", ""), kind: "conflict" },
    { name: "three change three paragraphs", c: (t: string) => t.replace("Third paragraph.", "Third, by C."), kind: "merged" },
  ])("heard in another order, the same text, conflicts and parents: $name", async ({ c: byC, kind }) => {
    const { peers, id } = await mergeWorld(open, 4);
    const [a, b, c, d] = peers as [Peer, Peer, Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "First, by A."));
    await savedFrom(b, id, (t) => (kind === "merged" ? t.replace("Second paragraph.", "Second, by B.") : t.replace("First paragraph.", "First, by B.")));
    await savedFrom(c, id, byC);
    await exchange(b, a);
    await exchange(c, a); // A: B then C
    await exchange(a, d); // D: all at once, then again from each writer in another order
    await exchange(c, d);
    await exchange(b, d);
    const { view } = await expectSettled(peers, id);
    expect(view.kind).toBe(kind);
  }, 600_000);

  it("three heads saved over at once: the version holds all of them, on every node", async () => {
    const { peers, id } = await mergeWorld(open, 4);
    const [a, b, c] = peers as [Peer, Peer, Peer, Peer];
    await add(a, id, "a0x");
    await add(b, id, "b0x");
    await add(c, id, "c0x");
    await exchange(b, a);
    await exchange(c, a);
    await add(a, id, "a1x");
    const { record } = await expectSettled(peers, id);
    expect(Math.max(...record.parents.map((r) => r.p.length))).toBe(4); // the edit's own, then the three heads
    await add(b, id, "b1x");
    await add(a, id, "a2x");
    await add(a, id, "a3x");
    await expectSettled(peers, id);
    await expectAllShown(peers, id, ["a0x", "b0x", "c0x", "a1x", "a2x", "a3x", "b1x"]);
  }, 600_000);

  it("crossed merges: one node merges A with B, another B with C, each writes on; nothing is applied twice", async () => {
    const { peers, id } = await mergeWorld(open, 3);
    const [a, b, c] = peers as [Peer, Peer, Peer];
    await add(a, id, "a0x");
    await add(b, id, "b0x");
    await add(c, id, "c0x");
    await exchange(b, a);
    await exchange(b, c);
    await add(a, id, "a1x");
    await add(c, id, "c1x");
    await expectSettled(peers, id);
    await expectAllShown(peers, id, ["a0x", "b0x", "c0x", "a1x", "c1x"]);
  }, 600_000);

  it("keep this version: refused when another version arrived since the list was read, and a request that does not say what it listed records none", async () => {
    const { peers, id } = await mergeWorld(open, 3);
    const [a, b, c] = peers as [Peer, Peer, Peer];
    await savedFrom(a, id, (t) => t.replace("First paragraph.", "Opening.").replace("Third paragraph.", "Third paragraph. a0x"));
    await savedFrom(c, id, (t) => t.replace("Second paragraph.", "Second by c0x."));
    await savedFrom(b, id, (t) => t.replace("First paragraph.", "First section.").replace("Second paragraph.", "Second paragraph. b0x"));
    await exchange(b, a);
    const [listed] = await on(a, () => listNoteConflicts(a.owner, a.ws));
    const shownThen = await loaded(a, id);
    await exchange(c, a);
    expect(await loaded(a, id), "the screen looks the same").toBe(shownThen);
    await expect(on(a, () => keepShownVersion(a.owner, a.ws, id, listed!.shown))).rejects.toMatchObject({ code: "conflict_changed" });
    // the answer says what each version has that the screen does not: the one that just arrived among them
    const refused = await on(a, () => keepShownVersion(a.owner, a.ws, id, listed!.shown)).catch((e: { versions: Array<{ paragraphs: string[] }> }) => e.versions);
    expect((refused as Array<{ paragraphs: string[] }>).map((v) => v.paragraphs.join("|")).join("\n")).toContain("Second by c0x.");
    await on(a, () => keepShownVersion(a.owner, a.ws, id)); // an old screen: it says nothing about what it listed
    await savedFrom(c, id, (t) => t.replace("Fourth paragraph.", "Fourth paragraph. c1x"));
    await exchangeAll(peers);
    for (const view of await views(peers, id)) expect(view.kind === "merged" && !view.text.includes("c0x"), view.text).toBe(false);
  }, 600_000);

  it("a save over a merged view without base_markdown cannot say what it holds: no parent of it is believed, and nothing is doubled", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await savedFrom(a, id, (t) => `${t}\nP0x\n`);
    await savedFrom(b, id, (t) => t.replace("Fourth paragraph.", "Fourth, by B."));
    await exchange(a, b);
    const over = await loaded(b, id);
    await on(b, () => b.call("PATCH", `/api/nodes/${id}`, { markdown: over.replace("P0x", "B4x P0x") }));
    await savedFrom(a, id, (t) => t.replace("Third paragraph.", "Third paragraph. a1x"));
    await both(a, b);
    for (const view of await views(peers, id)) expect(view.kind === "merged" && view.text.split("P0x").length > 2, view.text).toBe(false);
  }, 600_000);

  it("a record that could not come with its version (by way of an earlier build) arrives later, and every node shows the same", async () => {
    const { peers, id } = await mergeWorld(open, 4);
    const [a, b, c, old] = peers as [Peer, Peer, Peer, Peer];
    await add(a, id, "a0x");
    await add(b, id, "b0x");
    await exchange(b, a);
    await add(a, id, "a1x");
    await add(a, id, "a1y");
    await add(b, id, "b1x");
    const stripped = await bundleFor(a, old);
    delete stripped.seenParents;
    await take(old, stripped);
    await exchange(old, c);
    await exchange(b, c);
    expect(await kindOn(c, id), "without the record").toBe("needs-decision");
    await both(a, b);
    await exchange(a, c);
    await expectAllShown([a, b, c], id, ["a0x", "a1x", "a1y", "b0x", "b1x"]);
  }, 900_000);

  it("a later record that takes a merge back does so on every node, whatever had arrived first", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await add(a, id, "a0x");
    await add(a, id, "a0y");
    await add(b, id, "b0x");
    await add(b, id, "b0y");
    await both(a, b);
    expect(await kindOn(b, id)).toBe("merged");
    // the record the walk went through is now not to be believed (as a parent found by text is once an earlier version with that text arrives)
    for (const p of peers) await on(p, () => q(`UPDATE note_body_edits SET parent_by = 'latest' WHERE note_id = $1`, [id]));
    await on(a, () => a.call("PATCH", `/api/nodes/${id}`, { title: "Renamed" }));
    await exchange(a, b);
    expect(await kindOn(b, id)).toBe("needs-decision");
    // A took no versions of this note, so its view is worked out again here (the records above were changed by hand)
    await on(a, () => refreshShownBodies(a.ws, [id]));
  }, 600_000);

  it("records that name each other in a ring (damaged): no common version, and the bundle is still taken", async () => {
    const { peers, id } = await mergeWorld(open, 2);
    const [a, b] = peers as [Peer, Peer];
    await add(a, id, "s1x");
    await add(a, id, "s2x");
    await exchange(a, b);
    await add(a, id, "a0x");
    await add(a, id, "a0y");
    await add(b, id, "b0x");
    await on(b, () => q(`WITH made AS (SELECT e.version_key AS k, row_number() OVER (ORDER BY v.clock_wall, v.clock_counter) AS i FROM note_body_edits e
                           JOIN note_versions v ON v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key WHERE e.note_id = $1)
                         UPDATE note_body_edits e SET parent_keys = ARRAY[e.parent_keys[1], o.k] FROM made m, made o
                          WHERE e.note_id = $1 AND e.version_key = m.k AND m.i <= 2 AND o.i = 3 - m.i`, [id]));
    await exchange(a, b);
    expect(await kindOn(b, id)).toBe("needs-decision");
  }, 600_000);

  it("the cost of a view grows with the history, not by a factor at every crossed merge", async () => {
    const costAfter = async (rounds: number) => {
      for (const n of open.splice(0)) await n.close();
      const { peers, id } = await mergeWorld(open, 3);
      const [a] = peers as [Peer, Peer, Peer];
      for (let r = 0; r < rounds; r++) {
        for (const p of peers) for (const k of ["x", "y"]) await add(p, id, `${p.name}${r}${k}`);
        if (r < rounds - 1) await exchangeAll(peers);
      }
      for (const p of peers.slice(1)) await exchange(p, a);
      composed.n = 0;
      await on(a, () => refreshShownBodies(a.ws, [id]));
      expect(await kindOn(a, id)).toBe("merged");
      return composed.n;
    };
    const [short, long] = [await costAfter(3), await costAfter(6)];
    expect(long, `${short} merges at 3 rounds, ${long} at 6`).toBeLessThanOrEqual(3 * short);
  }, 1_800_000);

  it("random histories on two to four nodes: several rounds of splitting and merging, any order, duplicates and cut transfers: every word shown once", async () => {
    const seed = seedFrom("NOTE_PARENTS_SEED");
    console.log(`[note-parents] NOTE_PARENTS_SEED=${seed}`);
    class Killed extends Error {}
    const send = async (rng: Rng, from: Peer, to: Peer) => {
      const bundle = await bundleFor(from, to);
      if (rng.chance(0.15)) {
        await on(to, () => receiveChangeBundle(to.ws, [{ ...bundle, page: 1, pages: 1 }], { limits: { rows: 1, bytes: 4 * 1024 * 1024 }, afterSegment: async () => { throw new Killed("cut"); } }))
          .catch((e) => { if (!(e instanceof Killed)) throw e; });
        await on(to, () => resumeChangeBundles({ startup: true }));
        return;
      }
      await take(to, bundle);
      if (rng.chance(0.2)) await take(to, bundle);
    };
    for (const [round, count] of [2, 3, 4].entries()) {
      for (const n of open.splice(0)) await n.close();
      const rng = makeRng(seed + round);
      const { peers, id } = await mergeWorld(open, count);
      const words: string[] = [];
      for (let step = 0; step < 14 * count; step++) {
        const p = rng.pick(peers);
        if (rng.chance(0.5)) {
          const word = `${p.name}w${step}x`;
          await add(p, id, word);
          words.push(word);
        } else await send(rng, rng.pick(peers.filter((x) => x !== p)), p);
      }
      await exchangeAll(peers);
      await expectAllShown(peers, id, words, `NOTE_PARENTS_SEED=${seed} round ${round} (${count} nodes)`);
    }
  }, 1_800_000);
});
