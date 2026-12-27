// FOUR TO SIX NODES, THE PARAGRAPH MERGE SWITCHED ON, ONE OF THEM NOT UPGRADED YET, ANOTHER WITHOUT THE EARLIER VERSIONS (it stopped waiting for them): saves from a fresh or an older text, nodes cut off, bundles that wait,
// arrive in another order, twice or never, a process that dies while taking a bundle and starts again, and one device on the version before (its
// merge rule and data shape), which the others refuse whole until it is upgraded. The pieces are the ones the other multi-node tests use: a database per
// node (helpers/distSim/realNode.ts), the misbehaving network (distSim/network.ts), the real write routes and change bundles, and the checks of
// noteMergeChaos (helpers/noteMergeWorld.ts).
//
// The versions offered beside a note can lose a paragraph nobody deleted and show another twice (issue #3623: the three-way merge that builds them takes the
// text of a line merge that reported conflicts). A version made of such a merge's paragraphs that is broken in that way is counted (`known3623`) and not
// picked, and "keep both" is not picked where there was such a merge; PROPS_INCLUDE_KNOWN=1 takes none of that back. The fixed case at the end pins it.
//
// After the last delivery, over every node:
//   the same text, the same kind of view, the same rows, stamps and heads;
//   no typed word twice and no token nobody typed; no typed word missing unless a conflict said it or a version offered for a decision holds it;
//   every text ever sent is in history; a note made on any node is on every node;
//   a view that asks for a decision offers the same versions everywhere, and the decision made on one node is what all of them show.
//
// A story is a list of steps drawn from the seed before anything runs, so it is also its own trace: a red run prints it and writes it under
// test-results/traces/, and MANY_NODES_TRACE=<file> runs those steps without the generator. Replay a seed: MANY_NODES_SEED=<n> (with PROPS_RUNS as the
// red run had it).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../../db.js";
import { readHave } from "../../spine/stampedBundle.js";
import type { NoteConflictView } from "@onden/contract";
import { readChangeBundle } from "../../services/stampedBundle.js";
import { receiveChangeBundle, resumeChangeBundles } from "../../spine/stampedImport.js";
import { recomputeShownViews } from "../../services/receivedDerivation.js";
import { RealNode, currentNode } from "../helpers/distSim/realNode.js";
import { MemoryNetwork } from "../helpers/distSim/network.js";
import { makeRng } from "../helpers/distSim/rng.js";
import { registerShippedModules } from "../helpers/registerShippedModules.js";
import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";
import { mergeWholeBlocks } from "../../services/paragraphUnion.js";
import { INCLUDE_KNOWN, PROPS_RUNS, seedFrom } from "../helpers/propsConfig.js";
import { stampNumberClashes } from "../helpers/stampInvariant.js";
import { MERGE_NOTE_TEXT, asks, kindOn, loaded, mergeWorld, on, saidOn, stopKeepingEarlierVersions, textsKept } from "../helpers/noteMergeWorld.js";
import { expectSame, movedBy, resendAll, settleOver, type Peer } from "../helpers/stampedBundleWorld.js";
import { endedByTheTest } from "../helpers/stampedEnding.js";
import { isTestDatabase } from "../helpers/testDatabase.js";

/** Which node runs the version before: its rule, its switches and its data shape are read through the getters below every time they are used. */
const version = vi.hoisted(() => ({ old: null as object | null, current: (): object | null => null }));
/** The texts of the three-way merges for an offered version that reported conflicts and were used all the same (issue #3623). */
const lineMerge = vi.hoisted(() => ({ conflicted: [] as string[] }));
const isOld = () => version.old !== null && version.current() === version.old;

vi.mock("../../services/eventLog/bodyMerge.js", async (original) => ({
  ...(await original<typeof import("../../services/eventLog/bodyMerge.js")>()),
  get CURRENT_BODY_MERGE_RULE() { return isOld() ? 4 : 7; },
}));
vi.mock("../../services/noteMerge/switches.js", () => ({ PARAGRAPH_MERGE_RULE: 5, get SAVE_MERGES_BY_PARAGRAPH() { return !isOld(); } }));
vi.mock("../../services/noteMerge/index.js", async (original) => {
  const real = await original<typeof import("../../services/noteMerge/index.js")>();
  return {
    ...real,
    mergeSavedText: (...args: Parameters<typeof real.mergeSavedText>) => {
      const out = real.mergeSavedText(...args);
      if (args[3].by === "restore" && !out.clean) lineMerge.conflicted.push(out.merged);
      return out;
    },
  };
});
vi.mock("../../spine/syncDataShape.js", async (original) => {
  const real = await original<typeof import("../../spine/syncDataShape.js")>();
  return { ...real, get SYNC_DATA_SHAPE_VERSION() { return isOld() ? real.SYNC_DATA_SHAPE_VERSION - 1 : real.SYNC_DATA_SHAPE_VERSION; } };
});
version.current = currentNode;

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { version.old = null; for (const n of open.splice(0)) await n.close().catch(() => undefined); });

type Step =
  | { k: "hold"; n: number }
  | { k: "save"; n: number; para: number; at: "before" | "after" | "new"; stale: boolean; word: string }
  | { k: "delete"; n: number; doomed: number }
  | { k: "create"; n: number; word: string }
  | { k: "send"; from: number; to: number; sure?: boolean }
  | { k: "late"; from: number; to: number }
  | { k: "drain" }
  | { k: "resend"; pick: number }
  | { k: "deliver" }
  | { k: "cut"; from: number; to: number; at: "plan" | "segment"; after: number }
  | { k: "up"; n: number }
  | { k: "line"; n: number; off: boolean }
  | { k: "upgrade" };
type Story = { seed: number; nodes: number; old: number; steps: Step[] };

const EDITED = MERGE_NOTE_TEXT.trimEnd().split("\n\n");
/** Paragraphs only ever deleted, never edited: one that is gone once the conflict is settled stays gone through the writes after it. */
const DOOMED = ["Old list.", "Old plan."];
const BASE = `${EDITED[0]}\n\n${DOOMED[0]}\n\n${EDITED[1]}\n\n${DOOMED[1]}\n\n${EDITED[2]}\n\n${EDITED[3]}\n`;

/** The whole story of one seed: what every story does comes first, while no node is asked anything yet and nothing can keep a step from running; then
 *  `perNode` drawn steps for each node, with the old node's upgrade among them; then two nodes write one paragraph apart, so that a decision is asked. */
function storyOf(seed: number, nodes: number, perNode: number): Story {
  const rng = makeRng(seed);
  const old = 1 + rng.int(nodes - 1);
  const node = () => rng.int(nodes);
  const pair = () => { const from = node(); return { from, to: (from + 1 + rng.int(nodes - 1)) % nodes }; };
  let word = 0;
  type Save = Extract<Step, { k: "save" }>;
  const save = (n: number, stale: boolean): Save =>
    ({ k: "save", n, para: rng.int(EDITED.length), at: rng.pick(["before", "after", "after", "new"] as const), stale, word: `w${++word}n${n}x` });
  const create = (n: number): Step => ({ k: "create", n, word: `c${++word}x` });
  const cut = (): Step => ({ k: "cut", ...pair(), at: rng.chance(0.3) ? "plan" : "segment", after: 1 + rng.int(4) });
  const drawn = (): Step => {
    const roll = rng.next();
    if (roll < 0.07) return { k: "hold", n: node() };
    if (roll < 0.37) return save(node(), rng.chance(0.3));
    if (roll < 0.40) return { k: "delete", n: node(), doomed: rng.int(DOOMED.length) };
    if (roll < 0.43) return create(node());
    if (roll < 0.66) return { k: "send", ...pair() };
    if (roll < 0.70) return { k: "resend", pick: rng.int(1_000) };
    if (roll < 0.84) return { k: "deliver" };
    if (roll < 0.90) return cut();
    if (roll < 0.94) return { k: "up", n: node() };
    return { k: "line", n: node(), off: rng.chance(0.55) };
  };
  const a = (old + 1) % nodes, b = (old + 2) % nodes;
  const first: Step[] = [
    // the old node writes and offers its changes: refused
    save(old, false), { k: "send", from: old, to: a, sure: true }, { k: "drain" },
    // a node writes and deletes while off the line
    { k: "line", n: b, off: true }, save(b, false), { k: "delete", n: b, doomed: 0 }, { k: "line", n: b, off: false },
    // two bundles arrive newest first, and the newer one once more
    save(a, false), { k: "late", from: a, to: b },
    // a save from an older text
    { k: "hold", n: a }, save(a, false), save(a, true),
    // a bundle is cut in the middle and its receiver starts again
    save(a, false), create(a), create(a), { k: "cut", from: a, to: b, at: "segment", after: 1 }, save(a, false), { k: "up", n: b },
  ];
  const middle = Array.from({ length: perNode * nodes }, drawn);
  middle.splice(Math.floor(middle.length * (0.6 + rng.next() * 0.3)), 0, { k: "upgrade" });
  const last: Step[] = [
    { k: "up", n: a }, { k: "up", n: b }, { k: "line", n: a, off: true }, { k: "line", n: b, off: true },
    // both change the same paragraph (not add one beside it), so it is a decision
    { ...save(a, false), para: 0, at: "after" }, { ...save(b, false), para: 0, at: "after" },
  ];
  return { seed, nodes, old, steps: [...first, ...middle, ...last] };
}

const paragraphsOf = (text: string) => [...new Set(text.split(/\n{2,}/).map((t) => t.trim()).filter(Boolean))].sort().join("\n\n");
/** Whether `text` is what a line merge with conflicts gave (issue #3623), repeats taken out or not. */
const known = (text: string) => !INCLUDE_KNOWN && lineMerge.conflicted.some((c) => paragraphsOf(c) === paragraphsOf(text));

type Pages = Awaited<ReturnType<typeof readChangeBundle>>;
type Message = { from: string; to: string; pages: Pages };
class Killed extends Error {}

async function run(story: Story) {
  const where = `MANY_NODES_SEED=${story.seed} (${story.nodes} nodes, node ${"ABCDEF"[story.old]} is the old one)`;
  const tally = { saves: 0, stale: 0, offLineSaves: 0, deletes: 0, delivered: 0, late: 0, twice: 0, refusedOld: 0, killed: 0, halfWay: 0, restarted: 0, asked: 0, known3623: 0 };
  const { peers, id } = await mergeWorld(open, story.nodes);
  // the note with the paragraphs that may be deleted, on every node
  await on(peers[0]!, () => peers[0]!.call("PATCH", `/api/nodes/${id}`, { markdown: BASE, base_markdown: MERGE_NOTE_TEXT }));
  await settleStar(peers);
  // not the first node, which everyone's last exchanges go through, and not the old one; drawn from nothing, so a seed still tells its story
  const bare = peers.find((_, i) => i > 0 && i !== story.old)!;
  await stopKeepingEarlierVersions(bare);
  await settleStar(peers);
  version.old = peers[story.old]!.node;

  const net = new MemoryNetwork<Message>(makeRng(story.seed + 1), { drop: 0.08, duplicate: 0.12 });
  const read: Message[] = [], down = new Set<Peer>(), held = new Map<Peer, string>();
  const typed: string[] = [], created: string[] = [], deleted = new Set<string>(), offLine = new Set<Peer>();
  const sent: Array<{ text: string; base: string; by: Peer; stale: boolean }> = [];
  const lateWord = "latex";
  const named = (name: string) => peers.find((p) => p.name === name)!;
  const shapeOf = async (p: Peer) => on(p, async () => (await import("../../spine/syncDataShape.js")).SYNC_DATA_SHAPE_VERSION);

  const bundle = async (from: Peer, to: Peer): Promise<Pages> => {
    const have = await on(to, () => readHave(to.ws));
    return JSON.parse(JSON.stringify(await on(from, () => readChangeBundle(from.owner, from.ws, have, { realign: [], to: null, before: null })))) as Pages;
  };
  /** A node on another data shape refuses the bundle whole; any other refusal, and a bundle of another shape taken, is a finding. */
  const take = async (to: Peer, pages: Pages, limits?: Parameters<typeof receiveChangeBundle>[2]) => {
    const other = pages[0]!.dataShape !== await shapeOf(to);
    const outcome = await on(to, () => receiveChangeBundle(to.ws, structuredClone(pages), limits)).then(() => "taken", (e: { code?: string }) => {
      if (e instanceof Killed) return "killed";
      if (e.code === "bundle_data_shape" && other) return "refused";
      throw e;
    });
    if (other) { expect(outcome, `${where}: a bundle of another data shape was not refused`).toBe("refused"); tally.refusedOld++; }
        return outcome;
  };
  const deliver = async () => {
    const message = net.take();
    if (message && !down.has(named(message.to))) await take(named(message.to), message.pages);
  };
  const start = async (p: Peer) => {
    await p.node!.restart();
    const resumed = await on(p, () => resumeChangeBundles({ startup: true }));
    expect(resumed.filter((r) => r.outcome !== "taken"), `${where}: ${p.name} could not go on with what it was taking`).toEqual([]);
    down.delete(p);
    tally.restarted++;
  };
  const upgrade = async () => {
    const p = peers[story.old]!;
    if (version.old === null) return;
    version.old = null;
    await p.node!.restart();
    await on(p, () => recomputeShownViews()); // what a start does after a new merge rule (services/stampedJoin.ts)
  };
  const save = async (p: Peer, from: string, to: string, stale = false) => {
    await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: to, base_markdown: from }));
    sent.push({ text: to, base: from, by: p, stale });
    tally.saves++;
    if (offLine.has(p)) tally.offLineSaves++;
  };

  for (const step of story.steps) {
    if (step.k === "upgrade") { await upgrade(); continue; }
    if (step.k === "deliver") { await deliver(); continue; }
    if (step.k === "resend") {
      const again = read[step.pick % Math.max(read.length, 1)];
      if (again) net.send(again);
      continue;
    }
    if (step.k === "drain") { while (net.pending > 0) await deliver(); continue; }
    if (step.k === "late") {
      // past the network, so that it happens in every story: two bundles, the newer taken first, then the older, then the newer again
      const from = peers[step.from]!, to = peers[step.to]!;
      const older = await bundle(from, to);
      const before = await loaded(from, id);
      await save(from, before, before.replace(EDITED[1]!, `${EDITED[1]} ${lateWord}`));
      typed.push(lateWord);
      const newer = await bundle(from, to);
      for (const pages of [newer, older, newer]) expect(await take(to, pages), `${where}: a late or repeated bundle`).toBe("taken");
      tally.late++;
      tally.twice++;
      continue;
    }
    if (step.k === "line") {
      const p = peers[step.n]!;
      for (const other of peers) if (other !== p) net.partition(p.name, other.name, step.off);
      if (step.off) offLine.add(p); else offLine.delete(p);
      continue;
    }
    if (step.k === "up") { if (down.has(peers[step.n]!)) await start(peers[step.n]!); continue; }
    if (step.k === "send" || step.k === "cut") {
      const from = peers[step.from]!, to = peers[step.to]!;
      if (down.has(from) || down.has(to) || net.isCut(from.name, to.name)) continue;
      const message = { from: from.name, to: to.name, pages: await bundle(from, to) };
      read.push(message);
      if (step.k === "send") {
        const { drop } = net.faults;
        if (step.sure) net.faults.drop = 0;
        net.send(message);
        net.faults.drop = drop;
        continue;
      }
      // the process dies while it takes this one: it takes nothing more and writes nothing until it has started again
      let n = 0;
      const die = async () => { if (++n === step.after) throw new Killed("cut"); };
      const outcome = await take(to, message.pages, { limits: { rows: 1, bytes: 4 * 1024 * 1024 }, ...(step.at === "plan" ? { afterPlanStep: die } : { afterSegment: die }) });
      if (outcome !== "refused") down.add(to);
      if (outcome === "killed") {
        tally.killed++;
        // with something of the bundle still to take when the process died: the plan, or a segment after the first `n`
        if (step.at === "plan" || n < message.pages.reduce((sum, page) => sum + page.items.length, 0)) tally.halfWay++;
      }
      continue;
    }
    const p = peers[step.n]!;
    if (down.has(p)) continue;
    if (step.k === "create") {
      await on(p, () => p.call("POST", "/api/nodes", { title: step.word, markdown: step.word, space_id: p.space }));
      created.push(step.word);
      continue;
    }
    // a person never saves over a view that asks for a decision: that save is the decision, and drops what it leaves out
    if (asks(await kindOn(p, id))) continue;
    if (step.k === "hold") { held.set(p, await loaded(p, id)); continue; }
    if (step.k === "delete") {
      const base = await loaded(p, id), gone = DOOMED[step.doomed]!;
      if (!base.includes(`${gone}\n\n`)) continue;
      await save(p, base, base.replace(`${gone}\n\n`, ""));
      deleted.add(gone);
      tally.deletes++;
      continue;
    }
    const stale = step.stale ? held.get(p) : undefined;
    const base = stale ?? await loaded(p, id);
    const parts = base.trimEnd().split("\n\n");
    const i = parts.findIndex((t) => t.includes(EDITED[step.para]!));
    if (i < 0) continue;
    if (step.at === "new") parts.splice(i, 0, step.word);
    else parts[i] = step.at === "before" ? `${step.word} ${parts[i]}` : `${parts[i]} ${step.word}`;
    await save(p, base, `${parts.join("\n\n")}\n`, stale !== undefined);
    typed.push(step.word);
    if (stale !== undefined) { held.delete(p); tally.stale++; }
  }

  for (const p of down) await start(p);
  await upgrade();
  net.healAll();
  while (net.pending > 0) await deliver();
  await settleStar(peers);

  const texts = async () => Promise.all(peers.map(async (p) => ({ text: await loaded(p, id), kind: await kindOn(p, id) })));
  const seen = await texts();
  for (const [i, view] of seen.entries()) expect(view, `${where}: ${peers[i]!.name} shows another note than ${peers[0]!.name}`).toEqual(seen[0]);
  for (const p of peers.slice(1)) await expectSame(peers[0]!, p, where);
  const { text, kind } = seen[0]!;

  const words = new Set([...`${BASE}`.split(/\s+/), ...typed]);
  expect(text.split(/\s+/).filter((w) => !words.has(w)), `${where}: text nobody typed\n${text}`).toEqual([]);
  for (const word of [...typed, ...EDITED]) expect(text.split(word).length, `${where}: "${word}" twice\n${text}`).toBeLessThanOrEqual(2);

  const undeleted = DOOMED.filter((gone) => !deleted.has(gone));
  expect([...EDITED, ...undeleted].filter((kept) => !text.includes(kept)), `${where}: a paragraph nobody deleted is not shown\n${text}`).toEqual([]);

  // a word the note does not show is in a version a person is offered beside it, or a save conflict said it
  const said = (await Promise.all(peers.map((p) => saidOn(p, id)))).join("");
  lineMerge.conflicted = [];
  const beside = asks(kind) ? (await on(peers[0]!, () => peers[0]!.call("GET", `/api/sync/conflicts/${id}`)) as NoteConflictView).versions.map((v) => v.text ?? "") : [];
  const reachable = `${text}${said}${beside.join("\n")}`;
  const gone = typed.filter((w) => !reachable.includes(w));
  // a version that lost a paragraph to the known defect may have lost typed words with it
  if (gone.length > 0 && beside.some((v) => known(v) && EDITED.some((mark) => !v.includes(mark)))) tally.known3623++;
  else expect(gone, `${where}: typed words gone without a word said\n${text}`).toEqual([]);

  for (const p of peers) {
    expect(await on(p, () => stampNumberClashes(p.ws)), `${where}: ${p.name} holds one write's stamps with two authors, devices or times`).toEqual([]);
    const kept = await textsKept(p, id);
    // the one without the earlier versions keeps those of the heads only
    for (const s of p === bare ? [] : sent) {
      if (kept.has(s.text)) continue;
      // the one save that stores nothing: a stale one whose whole change the node's text already held
      const added = typed.filter((w) => s.text.includes(w) && !s.base.includes(w));
      expect(s.stale && added.length > 0, `${where}: a text ${s.by.name} sent is in no version of ${p.name}\n${s.text}`).toBe(true);
      expect([...kept].some((t) => added.every((w) => t.includes(w)) && t !== s.base), `${where}: a text ${s.by.name} sent is in no version of ${p.name}\n${s.text}`).toBe(true);
    }
    const titles = await on(p, async () => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE title = ANY($1) AND deleted_at IS NULL ORDER BY title`, [created])).rows.map((r) => r.title));
    expect(titles, `${where}: notes made while apart, on ${p.name}`).toEqual([...created].sort());
  }

  if (asks(kind)) {
    tally.asked++;
    tally.known3623 += await settleByPerson(peers, id, story, typed, undeleted, where);
  }
  await writeApart(peers, id, where);
  tally.delivered += net.stats.delivered;

  // Everything one node holds, sent again to another that has it all, stores nothing. This stands in for the ending every bundle test gets by itself
  // (helpers/stampedEnding.ts: a round and a full resend over every pair, which adds 5 to 17 s a story): what else it looks for, every node quiet and the
  // same and no stamp number with two writes, is asserted above on all of them.
  expect(movedBy(await resendAll(peers.at(-1)!, peers[0]!)), `${where}: a full resend stored something`).toBe(0);
  endedByTheTest();
  return tally;
}

/** A conflict left at the end is said and can be settled: every node lists the note and offers the same versions; a typed word that the choice takes away
 *  is named by what the screen says the choice leaves out; after one person has chosen, every node shows that and lists nothing. */
async function settleByPerson(peers: Peer[], id: string, story: Story, typed: readonly string[], undeleted: readonly string[], where: string): Promise<number> {
  const get = (p: Peer, path: string) => on(p, () => p.call("GET", `/api/sync/conflicts${path}`));
  const offers = await Promise.all(peers.map(async (p) => {
    const view = await get(p, `/${id}`) as NoteConflictView;
    return { text: view.current.text, versions: view.versions.map((v) => v.text ?? "").sort(), keep: view.keep_drops, both: view.both_drops, can: view.can_resolve };
  }));
  for (const [i, offer] of offers.entries()) expect(offer, `${where}: ${peers[i]!.name} offers another choice`).toEqual(offers[0]);
  const offered = offers[0]!;
  expect(offered.can, `${where}: the owner cannot settle it`).toBe(true);
  expect(offered.versions.length, `${where}: a decision asked with nothing to choose between`).toBeGreaterThan(0);

  const chooser = peers[story.seed % peers.length]!;
  lineMerge.conflicted = [];
  const view = await get(chooser, `/${id}`) as NoteConflictView;
  // by what they say, not in the order they come: that follows ids, which are new in every run
  const versions = [...view.versions].sort((x, y) => ((x.text ?? "") < (y.text ?? "") ? -1 : 1));
  const version = versions[story.seed % versions.length]!;
  let known3623 = 0;
  /** `text` holds every paragraph nobody deleted, and none twice; `one`: it reads the note one way, so an edited paragraph stands once in it. */
  const whole = (text: string, one: boolean, what: string): boolean => {
    const missing = [...EDITED, ...undeleted].filter((kept) => !text.includes(kept));
    const paragraphs = text.trimEnd().split("\n\n");
    const twice = one ? [...EDITED, ...DOOMED].filter((mark) => paragraphs.filter((t) => t.includes(mark)).length > 1)
      : paragraphs.filter((t, i) => paragraphs.indexOf(t) !== i);
    if (missing.length === 0 && twice.length === 0) return true;
    if (known(text)) { known3623++; return false; }
    expect({ missing, twice }, `${where}: ${what}\n${text}`).toEqual({ missing: [], twice: [] });
    return false;
  };
  whole(view.current.text, true, "the text shown");
  const sound = new Set(versions.filter((v) => whole(v.text ?? view.current.text, true, "a version offered")));
  let pick = (["keep", "both", "use"] as const)[Math.floor(story.seed / 7) % 3]!;
  if (pick === "use" && !sound.has(version)) pick = "keep";
  if (pick === "both" && !INCLUDE_KNOWN && lineMerge.conflicted.length > 0) pick = "keep";
  const choice = pick === "use" ? { use: version.id } : pick;
  await on(chooser, () => chooser.call("POST", `/api/sync/conflicts/${id}/resolve`, { token: view.token, choice }));
  const chosen = await loaded(chooser, id);
  whole(chosen, pick !== "both", `the note after choosing ${pick}`);
  const drops = (pick === "keep" ? view.keep_drops : pick === "both" ? view.both_drops : version.drops).join("\n");
  const before = [view.current.text, ...view.versions.map((v) => v.text ?? "")].join("\n");
  expect(typed.filter((w) => before.includes(w) && !chosen.includes(w) && !drops.includes(w)), `${where}: choosing ${pick} took words away without saying so\n${before}\n---\n${chosen}`).toEqual([]);
  await settleStar(peers);
  for (const p of peers) {
    expect(await loaded(p, id), `${where}: the choice (${pick}), on ${p.name}`).toBe(chosen);
    expect(((await get(p, "")) as { notes: { note_id: string }[] }).notes.map((c) => c.note_id), `${where}: ${p.name} still lists it after the choice`).not.toContain(id);
  }
  return known3623;
}

/** Then, on the settled note, up to four nodes write apart, each in a paragraph of its own: nobody is asked anything and every word is on every node. */
async function writeApart(peers: Peer[], id: string, where: string): Promise<void> {
  const words: string[] = [];
  const settled = await loaded(peers[0]!, id);
  for (const [i, p] of peers.slice(0, EDITED.length).entries()) {
    const base = await loaded(p, id);
    const parts = base.trimEnd().split("\n\n");
    const at = parts.findIndex((t) => t.includes(EDITED[i]!));
    expect(at, `${where}: "${EDITED[i]}" is gone from the settled note\n${base}`).toBeGreaterThanOrEqual(0);
    words.push(`apart${i}x`);
    parts[at] = `${parts[at]} ${words.at(-1)}`;
    await on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown: `${parts.join("\n\n")}\n`, base_markdown: base }));
  }
  await settleStar(peers);
  const seen = await Promise.all(peers.map(async (p) => ({ text: await loaded(p, id), kind: await kindOn(p, id) })));
  for (const [i, view] of seen.entries()) expect(view, `${where}: written apart, ${peers[i]!.name}`).toEqual(seen[0]);
  expect(asks(seen[0]!.kind), `${where}: paragraphs of their own ask for a decision\n${seen[0]!.text}`).toBe(false);
  expect(DOOMED.filter((gone) => !settled.includes(gone) && seen[0]!.text.includes(gone)), `${where}: a deleted paragraph is back\n${seen[0]!.text}`).toEqual([]);
  for (const word of words) expect(seen[0]!.text.split(word).length, `${where}: "${word}" written apart\n${seen[0]!.text}`).toBe(2);
}

/** Everyone to the first node and back out, until a whole round stores nothing. */
const settleStar = (peers: Peer[]) => settleOver([...peers.slice(1).map((p) => [p, peers[0]!] as const), ...peers.slice(1).map((p) => [peers[0]!, p] as const)]);

const TRACE_DIR = resolve(fileURLToPath(import.meta.url), "../../../../../../test-results/traces");
/** The story, so it can be run again after the generator changes. */
async function withTrace(story: Story, body: () => Promise<void>): Promise<void> {
  try { await body(); } catch (error) {
    mkdirSync(TRACE_DIR, { recursive: true });
    const file = resolve(TRACE_DIR, `many-nodes-${story.seed}-${Date.now()}.json`);
    writeFileSync(file, JSON.stringify(story));
    console.error(`[many-nodes] replay: MANY_NODES_SEED=${story.seed} PROPS_RUNS=${PROPS_RUNS}, or without the generator MANY_NODES_TRACE=${file}\n${JSON.stringify(story)}`);
    throw error;
  }
}

/** One story of four nodes in an ordinary run (a fifth takes the file past half a minute); PROPS_RUNS=5000 (the long property runs) tells ten longer ones,
 *  with four, five and six nodes in turn. */
const STORIES = Math.max(1, Math.min(10, Math.floor(PROPS_RUNS / 500)));
const storyFor = (seed: number) => (STORIES === 1 ? storyOf(seed, 4, 4) : storyOf(seed, 4 + (seed % 3), 7));

describe.skipIf(!isTestDatabase())("four to six nodes, cut off, killed half way, one on the version before", () => {
  it("they end with one note: nothing typed lost or doubled, every conflict said and settled", async () => {
    const seed = seedFrom("MANY_NODES_SEED");
    const replay = process.env.MANY_NODES_TRACE;
    const stories = replay ? [JSON.parse(readFileSync(replay, "utf8")) as Story] : Array.from({ length: STORIES }, (_, i) => storyFor(seed + i));
    for (const story of stories) {
      version.old = null;
      for (const n of open.splice(0)) await n.close();
      await withTrace(story, async () => {
        const started = Date.now();
        const tally = await run(story);
        console.log(`[many-nodes] MANY_NODES_SEED=${story.seed} nodes=${story.nodes} ${Math.round((Date.now() - started) / 1000)}s ${JSON.stringify(tally)}`);
        // a story that did not get to what it is for is not a green one (a replayed trace says itself what it holds)
        if (!replay) for (const k of ["stale", "offLineSaves", "deletes", "delivered", "late", "twice", "refusedOld", "halfWay", "restarted", "asked"] as const) expect(tally[k], `MANY_NODES_SEED=${story.seed}: no ${k} in this story`).toBeGreaterThan(0);
      });
    }
  }, 180_000 * STORIES);
});

describe("a version offered beside the note (issue #3623)", () => {
  itFailsBecause(/a paragraph nobody deleted is gone/)("keeps every paragraph nobody deleted, once", () => {
    const base = "First paragraph.\n\nOld list.\n\nSecond paragraph.\n\nOld plan.\n\nThird paragraph.\n\nFourth paragraph.\n";
    const incoming = "w6n1x\n\nFirst paragraph.\n\nSecond paragraph.\n\nOld plan.\n\nThird paragraph. w4n1x\n\nFourth paragraph.\n";
    const current = "w6n1x\n\nFirst paragraph. w12n3x w17n3x\n\nw3n3x Second paragraph.\n\nOld plan.\n\nw11n2x\n\nThird paragraph. w14n3x w10n3x\n\nw2n4x Fourth paragraph. w13n3x w18n4x\n";
    const paragraphs = mergeWholeBlocks(base, incoming, current).split("\n\n");
    for (const mark of EDITED) expect(paragraphs.filter((t) => t.includes(mark)).length, `a paragraph nobody deleted is gone or doubled: ${mark}`).toBe(1);
  });
});
