// Where an attribute's value came from travels with the write that set it: a value set by hand on one device stays a hand value on every other, so a later save of the
// note's text there does not replace it; a value the text gave (or an AI wrote) stays replaceable (spine/stampedMerge/dbAttributeSource.ts).
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { localNodeId, standAsideForImport } from "../spine/stamps.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import type { ActorCtx } from "../types.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { mergeWorld, on, savedFrom, loaded } from "./helpers/noteMergeWorld.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedFrom } from "./helpers/propsConfig.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { exchange, type Peer } from "./helpers/stampedBundleWorld.js";
import { makeCaller } from "./helpers/stampedWorld.js";

registerShippedModules();

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

type Three = [Peer, Peer, Peer];
type Order = readonly (readonly [number, number])[];
const ALL_PAIRS: Order = [[0, 1], [1, 2], [2, 0], [1, 0], [2, 1], [0, 2]];
const HEAD = /^---\n[\s\S]*?\n---\n/;

const settled = (p: Peer) => on(p, () => awaitAllDispatchers());
const tick = () => new Promise((r) => setTimeout(r, 5));
const row = (p: Peer, id: string) => on(p, async () => (await q<{ value: string; source: string }>(
  `SELECT value, source FROM node_attributes WHERE node_id = $1 AND key = 'stage'`, [id])).rows[0] ?? null);
const rows = (peers: Peer[], id: string) => Promise.all(peers.map((p) => row(p, id)));
async function save(p: Peer, id: string, change: (text: string) => string): Promise<void> {
  await savedFrom(p, id, change);
  await settled(p);
}
const stageLine = (stage: string) => (text: string) => `---\nstage: ${stage}\n---\n${text.replace(HEAD, "")}`;
const paragraph = (word: string, mark: string) => (text: string) => text.replace(new RegExp(`${word} paragraph[^\n]*`), `${word} paragraph, ${mark}.`);
const byHand = async (p: Peer, id: string, value: string) => { await on(p, () => p.call("PUT", `/api/nodes/${id}/attributes/stage`, { value })); await settled(p); };
const removeByHand = async (p: Peer, id: string) => { await on(p, () => p.call("DELETE", `/api/nodes/${id}/attributes/stage`)); await settled(p); };
const keep = async (p: Peer, id: string) => { await on(p, () => p.call("POST", `/api/sync/conflicts/${id}/keep-shown`, {})); await settled(p); };
const listed = async (p: Peer, id: string) => (await on(p, () => p.call("GET", "/api/sync/conflicts")) as { notes: { note_id: string }[] }).notes.some((n) => n.note_id === id);
/** `p` is a version that does not say on its writes of the note's `stage` where the value came from. */
const unmarked = (p: Peer, id: string) => on(p, async () => {
  const own = await localNodeId();
  for (const t of ["sync_stamps", "sync_stamp_heads"]) await q(`UPDATE ${t} SET meta = NULLIF(meta - 'source' - 'text', '{}'::jsonb) WHERE table_name = 'node_attributes' AND origin = $1 AND row_key = $2`, [own, `${id}/stage`]);
});

/** `p`'s column of the note's `stage` as an earlier version would have left it: it never followed a received write. Writes no stamp. */
const oldColumn = (p: Peer, id: string, source: string) => on(p, () => withEventTransaction(p.ws, async () => {
  await standAsideForImport(p.ws, "merge");
  await q(`UPDATE node_attributes SET source = $2 WHERE node_id = $1 AND key = 'stage'`, [id, source]);
}));

async function spread(peers: Peer[], order: Order = ALL_PAIRS, old?: { p: Peer; id: string }): Promise<void> {
  for (let round = 0; round < 8; round++) {
    let stored = 0;
    for (const [from, to] of order) {
      if (old) await unmarked(old.p, old.id);
      stored += (await exchange(peers[from]!, peers[to]!)).stored;
    }
    if (stored === 0) return;
  }
  throw new Error("the exchange did not settle");
}

/** Three devices holding one note whose text starts with `stage: s1`. */
async function world(old?: number): Promise<{ peers: Three; id: string }> {
  const made = await mergeWorld(open, 3);
  const peers = made.peers as Three;
  await save(peers[0], made.id, stageLine("s1"));
  await spread(peers, ALL_PAIRS, old === undefined ? undefined : { p: peers[old]!, id: made.id });
  return { peers, id: made.id };
}

const aiOn = (p: Peer): Promise<ActorCtx> => on(p, async () => {
  const actor = await persistActor(p.ws, { id: "", name: "Claude", role: "editor", type: "agent", tokenScope: { tokenId: "", allowedTools: null, access: "write", writeMode: "apply", expiresAt: null } });
  await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2::uuid, 'edit')`, [p.space, actor.id]);
  return { ...actor, tokenScope: undefined };
});

async function expectAll(peers: Peer[], id: string, value: string, source: string, why = ""): Promise<void> {
  expect(await rows(peers, id), why).toEqual(peers.map(() => ({ value, source })));
}

describe.skipIf(!isTestDb)("where a value came from travels with it", () => {
  it("set by hand on C, synced to A, A saves another paragraph: the hand value stays on every device", async () => {
    const { peers, id } = await world();
    const [a, , c] = peers;
    await byHand(c, id, "HAND");
    await exchange(c, a);
    expect(await row(a, id)).toEqual({ value: "HAND", source: "ui" });
    await save(a, id, paragraph("Second", "by A"));
    await spread(peers);
    await expectAll(peers, id, "HAND", "ui");
  }, 600_000);

  it.each<[string, Order]>([
    ["through B", [[2, 1], [1, 0]]],
    ["B last", [[2, 0], [0, 1]]],
    ["C to both", [[2, 1], [2, 0]]],
  ])("the hand value reaches the others %s: a save on either keeps it", async (_name, order) => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    await byHand(c, id, "HAND");
    for (const [from, to] of order) await exchange(peers[from]!, peers[to]!);
    await save(b, id, paragraph("Third", "by B"));
    await save(a, id, paragraph("Second", "by A"));
    await spread(peers);
    await expectAll(peers, id, "HAND", "ui");
  }, 600_000);

  it("a value the frontmatter gave stays the frontmatter's everywhere and follows the text on another device", async () => {
    const { peers, id } = await world();
    const [, b, c] = peers;
    await byHand(c, id, "HAND");
    await spread(peers);
    await removeByHand(c, id);
    await spread(peers);
    expect(await rows(peers, id)).toEqual([null, null, null]);
    await save(b, id, stageLine("s2"));
    await spread(peers);
    await expectAll(peers, id, "s2", "frontmatter");
    await save(c, id, stageLine("s3"));
    await spread(peers);
    await expectAll(peers, id, "s3", "frontmatter");
  }, 600_000);

  it("an AI's value, synced, is replaced by the person's edit of the text there", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    const ai = await aiOn(a);
    await on(a, () => makeCaller(ai)("PUT", `/api/nodes/${id}/attributes/stage`, { value: "by-ai" }));
    await settled(a);
    await spread(peers);
    await expectAll(peers, id, "by-ai", "dispatcher");
    await save(b, id, stageLine("s2"));
    await spread(peers);
    await expectAll(peers, id, "s2", "frontmatter");
  }, 600_000);

  it("a hand value chosen from the list of conflicts survives the next save", async () => {
    const { peers, id } = await world();
    const [a, , c] = peers;
    await save(a, id, stageLine("s2"));
    await tick();
    await byHand(c, id, "HAND");
    await spread(peers);
    expect(await listed(a, id)).toBe(true);
    await keep(a, id);
    await spread(peers);
    await expectAll(peers, id, "HAND", "ui");
    await save(a, id, paragraph("Second", "after the choice"));
    await spread(peers);
    await expectAll(peers, id, "HAND", "ui");
  }, 600_000);

  it("a value moved into the frontmatter, or set by hand, is exported and copied alike on every device", async () => {
    const { peers, id } = await world();
    const [a, , c] = peers;
    await save(c, id, (text) => `${text}\nowner:: inline\n\ndue:: soon\n`);
    await spread(peers);
    await save(c, id, (text) => text.replace("stage: s1", "stage: s1\nowner: front"));
    await on(c, () => c.call("PUT", `/api/nodes/${id}/attributes/due`, { value: "by-hand" }));
    await settled(c);
    await spread(peers);
    const seen = (p: Peer) => on(p, async () => {
      const note = await p.call("GET", `/api/nodes/${id}`) as { title: string; markdown: string };
      const file = (await p.call("POST", `/api/nodes/${id}/export-preview`, { title: note.title, markdown: note.markdown, format: "markdown" }) as { markdown: string }).markdown;
      const made = await p.call("POST", `/api/nodes/${id}/duplicate`, {}) as { id: string };
      const copied = (await q<{ key: string; value: string }>(`SELECT key, value FROM node_attributes WHERE node_id = $1 ORDER BY key`, [made.id])).rows;
      return { frontmatter: /^---\n([\s\S]*?)\n---/.exec(file)![1]!.split("\n").filter((l) => /^(stage|owner|due):/.test(l)).sort(), copied };
    });
    const there = await seen(c);
    expect(there.frontmatter).toEqual(["due: by-hand", "owner: front", "stage: s1"]);
    expect(await seen(a)).toEqual(there);
  }, 600_000);

  it("an AI's value confirmed by hand (the same value) is the person's on the other devices too", async () => {
    const { peers, id } = await world();
    const [a, b] = peers;
    const ai = await aiOn(a);
    await on(a, () => makeCaller(ai)("PUT", `/api/nodes/${id}/attributes/stage`, { value: "by-ai" }));
    await settled(a);
    await spread(peers);
    await byHand(a, id, "by-ai");
    await spread(peers);
    await expectAll(peers, id, "by-ai", "ui");
    await save(b, id, stageLine("s2"));
    await spread(peers);
    await expectAll(peers, id, "by-ai", "ui");
  }, 600_000);

  it("an old device sets a value by hand: it stays", async () => {
    const { peers, id } = await world(2);
    const [a, , c] = peers;
    await byHand(c, id, "HAND");
    await spread(peers, ALL_PAIRS, { p: c, id });
    await save(a, id, paragraph("Second", "by A"));
    await spread(peers, ALL_PAIRS, { p: c, id });
    await expectAll(peers, id, "HAND", "ui");
  }, 600_000);

  it("an old device's hand value passed on by another device is a hand value there too", async () => {
    const { peers, id } = await world(2);
    const [a, b, c] = peers;
    await byHand(c, id, "HAND");
    await unmarked(c, id);
    await exchange(c, a);
    await exchange(a, b);
    expect(await row(b, id)).toEqual({ value: "HAND", source: "ui" });
    await save(b, id, paragraph("Second", "by B"));
    await spread(peers, ALL_PAIRS, { p: c, id });
    await expectAll(peers, id, "HAND", "ui");
  }, 600_000);

  it("an old device's text values keep following the text", async () => {
    const { peers, id } = await world(2);
    const [a, , c] = peers;
    await save(c, id, stageLine("s2"));
    await spread(peers, ALL_PAIRS, { p: c, id });
    await expectAll(peers, id, "s2", "frontmatter");
    await save(a, id, stageLine("s3"));
    await spread(peers, ALL_PAIRS, { p: c, id });
    await expectAll(peers, id, "s3", "frontmatter");
  }, 600_000);

  // Writes from before the update carry no mark, and an earlier version's column does not follow what it receives: a relay's column says nothing of the write.
  it("an unmarked write through a relay leaves the receiver's column: its own hand value stays one", async () => {
    const { peers, id } = await world();
    const [hub, desk, phone] = peers; // the note was made on the hub: its creation is already everywhere, marked
    await byHand(phone, id, "H1");
    await unmarked(phone, id);
    for (const to of [hub, desk]) { await exchange(phone, to); await oldColumn(to, id, "frontmatter"); }
    await tick();
    await byHand(desk, id, "H2");
    await unmarked(desk, id);
    await exchange(desk, hub);
    await oldColumn(hub, id, "frontmatter");
    // every device updated
    await exchange(hub, phone);
    expect(await row(phone, id)).toEqual({ value: "H2", source: "ui" });
    await save(phone, id, paragraph("Second", "by the phone"));
    await spread(peers);
    expect((await rows(peers, id)).map((r) => r?.value)).toEqual(["H2", "H2", "H2"]);
  }, 600_000);

  it("an unmarked write through a relay leaves the receiver's column: a text value goes on following the text", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    await byHand(b, id, "HAND");
    await unmarked(b, id);
    await exchange(b, c);
    await oldColumn(c, id, "frontmatter");
    await save(c, id, paragraph("Second", "by C")); // C puts the text's s1 back
    await unmarked(c, id);
    await exchange(c, b);
    await oldColumn(b, id, "ui");
    expect(await row(b, id)).toEqual({ value: "s1", source: "ui" });
    // every device updated
    await exchange(b, a);
    expect(await row(a, id)).toEqual({ value: "s1", source: "frontmatter" });
    await save(a, id, stageLine("s2"));
    await spread(peers);
    expect((await rows(peers, id)).map((r) => r?.value)).toEqual(["s2", "s2", "s2"]);
  }, 600_000);

  // Keeping writes the source into the stamp; the keeping device's own row has to say the hand's too, or its next save replaces the value.
  it("kept on a device whose text wrote another value: its next save of another paragraph leaves the hand value", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    await save(a, id, stageLine("H1"));
    await tick();
    await save(b, id, stageLine("TB0"));
    await tick();
    await byHand(c, id, "H1");
    await spread(peers);
    expect(await listed(b, id)).toBe(true);
    await keep(b, id);
    await spread(peers);
    await expectAll(peers, id, "H1", "ui");
    await save(b, id, paragraph("Second", "by B"));
    await spread(peers);
    await expectAll(peers, id, "H1", "ui");
  }, 600_000);

  it("kept on the device whose text gave the value: its own change of the text leaves the hand value", async () => {
    const { peers, id } = await world();
    const [a, b, c] = peers;
    await byHand(c, id, "x");
    await tick();
    await byHand(b, id, "y");
    await tick();
    await save(a, id, stageLine("x"));
    await spread(peers);
    await keep(a, id);
    await spread(peers);
    await expectAll(peers, id, "x", "ui");
    await save(a, id, stageLine("z"));
    await spread(peers);
    await expectAll(peers, id, "x", "ui");
  }, 600_000);

  // Random: hand sets and text saves of one field and of paragraphs, any order of arrival, one device old in the odd runs.
  // [seed, one device is old]. Replay a red run: SOURCE_SEED=<the seed in the message minus its number>. SOURCE_RUNS=200 searches further.
  const fresh = Array.from({ length: Number(process.env.SOURCE_RUNS ?? 10) }, (_, run) => [seedFrom("SOURCE_SEED") + run, run % 2 === 1] as const);
  // a hand value of an old device that reached one device directly and another only through it
  const KEPT: (readonly [number, boolean])[] = [[1806188905, true]];
  it.each([...fresh, ...KEPT])("random history %i (an old device: %s): a value set by hand is only replaced by hand", async (seed, withOld) => {
    let state = seed % 2147483646 + 1;
    const below = (n: number) => { state = state * 48271 % 2147483647; return state % n; };
    const old = withOld ? below(3) : undefined;
    const { peers, id } = await world(old);
    const log: string[] = [`old ${old ?? "none"}`];
    let hand: string | null = null;
    for (let round = 0; round < 3; round++) {
      const order = [...ALL_PAIRS].map((o) => [below(1000), o] as const).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
      const p = peers[below(3)]!;
      const mark = `${p.name}${round}`;
      const kind = below(3);
      log.push(`${p.name}:${["hand", "text", "paragraph"][kind]} then ${order.map((o) => o.join("")).join(" ")}`);
      if (kind === 0) { await byHand(p, id, mark); hand = mark; }
      else if (kind === 1) await save(p, id, stageLine(mark));
      else await save(p, id, paragraph("Third", mark));
      await tick();
      await spread(peers, order, old === undefined ? undefined : { p: peers[old]!, id });
      const expected = hand ?? (/^stage: (\S+)$/m.exec(await loaded(peers[0], id))?.[1] ?? null);
      const why = `seed ${seed}: ${log.join("; ")}`;
      expect((await rows(peers, id)).map((r) => [r?.value, r?.source]), why).toEqual(peers.map(() => [expected, hand ? "ui" : "frontmatter"]));
    }
  }, 900_000);
});
