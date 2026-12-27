import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode } from "./helpers/distSim/realNode.js";
import { kindOn, loaded, on } from "./helpers/noteMergeWorld.js";
import { exchange, manyPeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const save = (p: Peer, id: string, base: string, markdown: string) => on(p, () => p.call("PATCH", `/api/nodes/${id}`, { markdown, base_markdown: base }));

/** What the person can get at on this node: the shown text, and while the note asks, the versions standing beside it (a merged view asks nothing: the next
 *  save ends them). */
async function reachable(p: Peer, id: string): Promise<{ shown: string; kind: string; offered: string }> {
  const shown = await loaded(p, id), kind = await kindOn(p, id);
  const versions = (await on(p, () => q<{ v: string }>(`SELECT value AS v FROM sync_stamp_heads WHERE row_key = $1 AND field = 'body'`, [id]))).rows.map((r) => r.v);
  return { shown, kind, offered: [shown, ...(kind === "merged" ? [] : versions)].join("\n") };
}

const FIRST = "P1.\n\nP2.\n\nP3.\n", ONE = "P1. b1\n\nP2.\n\nP3.\n", TWO = "P1. b1\n\nP2. b2\n\nP3.\n";

/** A note B changed twice (P1, then P2) and A changed twice (P1 as well, so that it is one paragraph both changed: in different paragraphs the two are
 *  merged and nothing is asked), then B heard A: B asks. A window on B still stands on ONE. `theirs` is what A writes. */
async function world(devices = 2, theirs = ["P1. a1\n\nP2.\n\nP3.\n", "P1. a1 a2\n\nP2.\n\nP3.\n"], kind = "conflict"): Promise<{ peers: Peer[]; id: string }> {
  const peers = await manyPeers(open, devices);
  const [a, b] = peers as [Peer, Peer];
  const { id } = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: FIRST, space_id: a.space })) as { id: string };
  for (const p of peers.slice(1)) await exchange(a, p);
  await save(b, id, FIRST, ONE);
  await save(b, id, ONE, TWO);
  await save(a, id, FIRST, theirs[0]!);
  await save(a, id, theirs[0]!, theirs[1]!);
  await exchange(a, b);
  expect(await kindOn(b, id)).toBe(kind);
  return { peers, id };
}
const expectWords = (text: string, words: string[]) => { for (const word of words) expect(text, word).toContain(word); };

const MINE = "P1.\n\nX. b1\n\nP2.\n\nP3.\n";

/** B added one paragraph and saved once; A changed P3; B heard A and asks. B's editor still stands on what it saved. */
async function savedOnce(): Promise<{ a: Peer; b: Peer; id: string }> {
  const [a, b] = await manyPeers(open, 2) as [Peer, Peer];
  const { id } = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: FIRST, space_id: a.space })) as { id: string };
  await exchange(a, b);
  await save(b, id, FIRST, MINE);
  await save(a, id, FIRST, "P1.\n\nP2.\n\nP3. a1\n");
  await save(a, id, "P1.\n\nP2.\n\nP3. a1\n", "P1.\n\nP2.\n\nP3. a1 a2\n");
  await exchange(a, b);
  return { a, b, id };
}

/** b1 was typed on the version not shown: it is not on the screen (nor was it before the save), but the note goes on asking and offers it. */
async function stillAsksWithBoth(p: Peer, id: string, shownWords: string[]): Promise<void> {
  const after = await reachable(p, id);
  expectWords(after.shown, shownWords);
  expectWords(after.offered, ["b1", "b2"]);
  expect(after.kind).not.toBe("merged");
}

describe.skipIf(!isTestDatabase())("a save from a window stopped at an older text, on a note with two versions", () => {
  it("keeps what was typed since that window was opened on offer, also after the next save", async () => {
    const { peers: [a, b], id } = await world() as { peers: [Peer, Peer]; id: string };
    await save(b, id, ONE, `${ONE}\nP4. old window\n`);
    await stillAsksWithBoth(b, id, ["a1 a2", "old window"]);
    const shown = await loaded(b, id);
    await save(b, id, shown, `${shown}\nP5. later\n`);
    await stillAsksWithBoth(b, id, ["a1 a2", "old window", "later"]);
    await exchange(b, a);
    await stillAsksWithBoth(a, id, ["a1 a2", "old window", "later"]);
  }, 300_000);

  it("in different paragraphs nothing is asked, and the save from the old text adds to the merged one", async () => {
    const { peers: [a, b], id } = await world(2, ["P1.\n\nP2.\n\nP3. a1\n", "P1.\n\nP2.\n\nP3. a1 a2\n"], "merged") as { peers: [Peer, Peer]; id: string };
    await save(b, id, ONE, `${ONE}\nP4. old window\n`);
    expect(await loaded(b, id)).toBe("P1. b1\n\nP2. b2\n\nP3. a1 a2\n\nP4. old window\n");
    await exchange(b, a);
    expect([await loaded(a, id), await kindOn(a, id)]).toEqual([await loaded(b, id), await kindOn(b, id)]);
  }, 300_000);

  it("keeps it when a second save of that window arrives too, sent from a queue without the first answer", async () => {
    const { peers: [, b], id } = await world() as { peers: [Peer, Peer]; id: string };
    await save(b, id, ONE, `${ONE}\nP4. old window\n`);
    await save(b, id, `${ONE}\nP4. old window\n`, `${ONE}\nP4. old window\n\nP5. later\n`);
    await stillAsksWithBoth(b, id, ["a1 a2", "old window", "later"]);
    expect((await loaded(b, id)).match(/old window/g)).toHaveLength(1);
  }, 300_000);

  it("keeps it on a third device that hears both", async () => {
    const { peers: [a, b, c], id } = await world(3) as { peers: [Peer, Peer, Peer]; id: string };
    await save(b, id, ONE, `${ONE}\nP4. old window\n`);
    await exchange(b, c);
    await exchange(a, c);
    expectWords((await reachable(c, id)).offered, ["b1", "b2", "a1 a2", "old window"]);
  }, 300_000);

  it("changes no text for a save of the title alone", async () => {
    const { peers: [, b], id } = await world() as { peers: [Peer, Peer]; id: string };
    const before = await loaded(b, id);
    await on(b, () => b.call("PATCH", `/api/nodes/${id}`, { title: "Plan 2", markdown: ONE, base_markdown: ONE }));
    expect(await loaded(b, id)).toBe(before);
    expectWords((await reachable(b, id)).offered, ["b1", "b2", "a1 a2"]);
  }, 300_000);

  it.each([
    ["goes on in the paragraph", "P1.\n\nX. b1 more\n\nP2.\n\nP3.\n", ["X. b1 more"]],
    ["rewrites the paragraph", "P1.\n\nY. rewritten\n\nP2.\n\nP3.\n", ["Y. rewritten"]],
    ["removes the paragraph", "P1.\n\nP2.\n\nP3.\n\nP4.\n", ["P4."]],
  ])("an editor that saved once and %s gets neither two of it nor the old one back", async (_what, next, has) => {
    const { b, id } = await savedOnce();
    await save(b, id, MINE, next);
    const shown = await loaded(b, id);
    expectWords(shown, has);
    expect(shown).not.toMatch(/X\. b1(?! more)/);
    expect(await kindOn(b, id)).not.toBe("merged");
  }, 300_000);

  it("two windows on the same old text do not put their paragraph in twice more than the server's own merge does", async () => {
    const [a, b] = await manyPeers(open, 2) as [Peer, Peer];
    const { id } = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: FIRST, space_id: a.space })) as { id: string };
    await exchange(a, b);
    await save(b, id, FIRST, MINE);
    await save(b, id, MINE, MINE.replace("P2.", "P2. b2"));
    await save(a, id, FIRST, "P1.\n\nP2.\n\nP3. a1\n");
    await save(a, id, "P1.\n\nP2.\n\nP3. a1\n", "P1.\n\nP2.\n\nP3. a1 a2\n");
    await exchange(a, b);
    await save(b, id, MINE, MINE.replace("X. b1", "X. b1 w1"));
    await save(b, id, MINE, MINE.replace("X. b1", "X. b1 w2"));
    expect((await loaded(b, id)).match(/X\. b1/g)).toHaveLength(1);
    await stillAsksWithBoth(b, id, ["a1 a2", "w2"]);
  }, 300_000);

  // A third device goes on from the text B's editor stands on: B's save names that text only if what it stores carries it (services/bodyLineage.ts).
  it.each([["before", true], ["after", false]] as const)("keeps b1 when a third device goes on from the same text, %s B's save", async (_when, first) => {
    const [a, b, c] = await manyPeers(open, 3) as [Peer, Peer, Peer];
    const { id } = await on(a, () => a.call("POST", "/api/nodes", { title: "Plan", markdown: FIRST, space_id: a.space })) as { id: string };
    await exchange(a, b); await exchange(a, c);
    await save(b, id, FIRST, ONE); await exchange(b, c);
    await save(a, id, FIRST, "P1.\n\nP2.\n\nP3. a1\n");
    await save(a, id, "P1.\n\nP2.\n\nP3. a1\n", "P1.\n\nP2.\n\nP3. a1 a2\n");
    await exchange(a, b);
    if (first) await save(c, id, ONE, TWO);
    await save(b, id, ONE, `${ONE}\nP4. going on\n`);
    if (!first) await save(c, id, ONE, TWO);
    await exchange(c, b); await exchange(b, c);
    for (const p of [b, c]) expectWords((await reachable(p, id)).offered, ["b1", "b2", "a1 a2", "going on"]);
  }, 300_000);
});
