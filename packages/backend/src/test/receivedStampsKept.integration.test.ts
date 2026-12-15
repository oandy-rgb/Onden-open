// A received change bundle keeps the stamps of the writes it carries exactly as they were sent: the Eg-walker step-1 plan's batch 0 asks for this test before the peer
// transport is switched on (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §1.1 "半項" and §1.2; the same-point insert rule orders by (origin, seq), so a
// receiver that renumbered, merged or dropped a stamp would order inserts differently from its sender). spine/stamps.ts ForeignStamp states the rule; adoptForeignStamp's
// path has its test (syncStamps.integration.test.ts); this one is the change-bundle path (spine/stampedImport.ts applyChangeBundle → stampedMerge storeMergedRows).
// The writers are B and C, which both joined A from its snapshot, so their own sequence numbers both start at 1: the same number under two origins is the normal case, and
// a receiver that keyed a stamp by its number alone would lose one of them. The receiver is A (and A2, a copy of A taken before anything is delivered).
// What is proved, per stamp of origin B or C that a bundle carried (the winner of a unit and each other head):
//   kept      the receiver holds it under the same (table, row, unit, origin, seq) with the same clock reading, author, device and `saw`;
//   no loss   or a stamp the receiver holds on the same unit has seen it (saw[origin] ≥ seq: the merge rule drops what was seen, stampedMerge/unit.ts);
//   nothing   every stamp of B or C the receiver holds that it did not hold before was in a bundle as it is; taking a bundle writes no stamp of the receiver's own origin and
//   invented  does not move its sequence number (a stamp of its own origin goes only where a received write that saw it took its place); what it says it holds of each origin (`have`) is what the bundles said it would hold (upTo), no more, no less;
// with the bundles' items shuffled and each row's stamps reversed (out of order), B's and C's writes interleaved in time (the clock readings of the two origins alternate),
// in two deliveries: B's and C's bundles taken directly (C's first), and one bundle relayed by C that carries both origins; each compared with A2 that took the same
// writes in order and with the writers once all three have exchanged (the same stamps and heads everywhere). A negative control tampers with a copy of the receiver
// (one stamp renumbered, one clock reading moved, one stamp dropped) and the check names each.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres: helpers/distSim/postgresNodes.ts), closed after each test.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import type { BundleItem, ChangeBundle, WireStamp } from "../spine/snapshotSql.js";
import { readHave } from "../spine/stampedBundle.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { bundleFor, exchange, expectSame, makeRng, nodeIdOf, settleOver, take, threePeers, writeFor, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const nodes: RealNode[] = [];
afterEach(async () => { for (const n of nodes.splice(0)) await n.close().catch(() => undefined); });

/** No permanent delete and no id made again: those end a row's stamps by design (a tombstone), which is not what is checked here. */
const NO_PURGE = { weights: { purge: 0, recreate: 0 } } as const;

/** What identifies one stamp of one unit, and what must come through unchanged. */
type Stamp = { label: string; rowKey: string; field: string; origin: string; seq: number; wall: number; counter: number; author: string | null; device: string | null; saw: Record<string, number> };
const unitOf = (s: Pick<Stamp, "label" | "rowKey" | "field">) => `${s.label}|${s.rowKey}|${s.field}`;
const keyOf = (s: Stamp) => `${unitOf(s)}|${s.origin}|${s.seq}`;
const contentOf = (s: Stamp) => JSON.stringify([s.wall, s.counter, s.author, s.device, Object.entries(s.saw).sort(([x], [y]) => (x < y ? -1 : 1))]);

const stampsOfItem = (item: BundleItem): WireStamp[] => (item.kind === "row" ? item.stamps : [item.stamp]);
/** Every stamp a bundle carries, the winner of each unit and its other heads, in the order of the bundle. */
function carriedBy(bundle: ChangeBundle): Stamp[] {
  return bundle.items.flatMap(stampsOfItem).flatMap((s) => [s, ...s.heads.map((h) => ({ ...h, label: s.label, rowKey: s.rowKey, field: s.field }))])
    .map((s) => ({ label: s.label, rowKey: s.rowKey, field: s.field, origin: s.origin, seq: s.seq, wall: s.wall, counter: s.counter, author: s.author, device: s.device, saw: s.saw ?? {} }));
}

/** Every stamp a node holds (sync_stamps and sync_stamp_heads) of the workspace. */
const heldBy = (p: Peer): Promise<Stamp[]> => onNode(p.node, async () => (await q<Stamp>(
  `SELECT table_name AS label, row_key AS "rowKey", field, origin, seq::float8 AS seq, hlc_wall::float8 AS wall, hlc_counter AS counter, author, device::text AS device, saw
     FROM sync_stamps WHERE workspace_id = $1
   UNION ALL
   SELECT table_name, row_key, field, origin, seq::float8, hlc_wall::float8, hlc_counter, author, device::text, saw FROM sync_stamp_heads WHERE workspace_id = $1`, [p.ws])).rows);

const nextSeqOf = (p: Peer): Promise<string> => onNode(p.node, async () => (await q<{ n: string }>(`SELECT next_seq::text AS n FROM sync_clock WHERE workspace_id = $1`, [p.ws])).rows[0]?.n ?? "none");

/** The bundle as a sender that does not sort would send it: items in a seeded random order, each row's stamps and each stamp's heads reversed. */
function outOfOrder(bundle: ChangeBundle, seed: number): ChangeBundle {
  const rng = makeRng(seed);
  const items = bundle.items.map((item): BundleItem => item.kind === "row"
    ? { ...item, stamps: [...item.stamps].reverse().map((s) => ({ ...s, heads: [...s.heads].reverse() })) }
    : { ...item, stamp: { ...item.stamp, heads: [...item.stamp.heads].reverse() } });
  for (let i = items.length - 1; i > 0; i--) { const j = rng.int(i + 1); [items[i], items[j]] = [items[j]!, items[i]!]; }
  return { ...bundle, items };
}

/** B and C write in turns (their clock readings alternate), on the same shared notes: concurrent writes to one unit, kept as other heads. */
async function interleavedWrites(b: Peer, c: Peer, seed: number): Promise<void> {
  const rng = makeRng(seed);
  for (let turn = 0; turn < 8; turn++) { await writeFor(b, rng, 3, NO_PURGE); await writeFor(c, rng, 3, NO_PURGE); }
}

/** How many times the origin changes along the stamps of `origins` sorted by clock reading: 1 would be "all of one, then all of the other". */
function alternations(stamps: Stamp[], origins: readonly string[]): number {
  const sorted = stamps.filter((s) => origins.includes(s.origin)).sort((x, y) => x.wall - y.wall || x.counter - y.counter);
  return sorted.reduce((n, s, i) => n + (i > 0 && s.origin !== sorted[i - 1]!.origin ? 1 : 0), 0);
}

/**
 * The three properties at `receiver`, which held `before` and then took `bundles` (as delivered). `writers`: the origins checked. Returns the problems, each naming the stamp.
 */
async function checkKept(receiver: Peer, before: Stamp[], seqBefore: string, haveBefore: Awaited<ReturnType<typeof readHave>>, bundles: ChangeBundle[], writers: readonly string[]): Promise<string[]> {
  const problems: string[] = [];
  const local = await nodeIdOf(receiver);
  const held = await heldBy(receiver);
  const heldByKey = new Map<string, Stamp[]>();
  for (const s of held) heldByKey.set(keyOf(s), [...(heldByKey.get(keyOf(s)) ?? []), s]);
  const heldByUnit = new Map<string, Stamp[]>();
  for (const s of held) heldByUnit.set(unitOf(s), [...(heldByUnit.get(unitOf(s)) ?? []), s]);
  const carried = bundles.flatMap(carriedBy).filter((s) => writers.includes(s.origin));
  const carriedByKey = new Map<string, Set<string>>();
  for (const s of carried) carriedByKey.set(keyOf(s), (carriedByKey.get(keyOf(s)) ?? new Set()).add(contentOf(s)));

  for (const s of carried) {
    const here = heldByKey.get(keyOf(s)) ?? [];
    if (here.length > 1 && new Set(here.map(contentOf)).size > 1) problems.push(`two contents held for ${keyOf(s)}`);
    if (here.length > 0) {
      if (!here.some((h) => contentOf(h) === contentOf(s))) problems.push(`changed: ${keyOf(s)} sent ${contentOf(s)}, held ${here.map(contentOf).join(" / ")}`);
      continue;
    }
    const seen = (heldByUnit.get(unitOf(s)) ?? []).some((h) => (h.saw[s.origin] ?? -1) >= s.seq);
    if (!seen) problems.push(`lost: ${keyOf(s)} ${contentOf(s)} is not held and nothing held on its unit has seen it`);
  }
  const beforeKeys = new Set(before.map((s) => `${keyOf(s)}|${contentOf(s)}`));
  for (const s of held) {
    if (!writers.includes(s.origin) || beforeKeys.has(`${keyOf(s)}|${contentOf(s)}`)) continue;
    if (!carriedByKey.get(keyOf(s))?.has(contentOf(s))) problems.push(`invented: ${keyOf(s)} ${contentOf(s)} is held but no bundle carried it so`);
  }
  // the receiver's own stamps: none added or changed; one is gone only where a write that saw it took its place
  const heldKeys = new Set(held.map((s) => `${keyOf(s)}|${contentOf(s)}`));
  for (const s of held) if (s.origin === local && !beforeKeys.has(`${keyOf(s)}|${contentOf(s)}`)) problems.push(`own origin: ${keyOf(s)} ${contentOf(s)} was written by taking a bundle`);
  for (const s of before) {
    if (s.origin !== local || heldKeys.has(`${keyOf(s)}|${contentOf(s)}`)) continue;
    if (!(heldByUnit.get(unitOf(s)) ?? []).some((h) => (h.saw[s.origin] ?? -1) >= s.seq)) problems.push(`own origin: ${keyOf(s)} is gone and nothing held on its unit has seen it`);
  }
  if (await nextSeqOf(receiver) !== seqBefore) problems.push(`taking the bundles moved the receiver's sequence number from ${seqBefore} to ${await nextSeqOf(receiver)}`);
  // what the receiver says it holds of each writer: the most any bundle said it would hold (upTo), or what it held before
  const have = await onNode(receiver.node, () => readHave(receiver.ws));
  for (const label of new Set([...Object.keys(have), ...bundles.flatMap((b) => Object.keys(b.upTo))])) for (const o of writers) {
    const expected = Math.max(haveBefore[label]?.[o] ?? 0, ...bundles.map((b) => b.upTo[label]?.[o] ?? 0));
    const got = have[label]?.[o] ?? 0;
    if (got !== expected) problems.push(`have ${label}/${o}: ${got}, the bundles said ${expected}`);
  }
  return problems;
}

/** A, B, C (B and C joined A; each admits the other two); B and C write in turns; A2 is a copy of A from before anything is delivered. */
async function setUp(seed: number) {
  const [a, b, c] = await threePeers(nodes);
  await interleavedWrites(b!, c!, seed);
  const a2n = await RealNode.open("a2", a!.node!);
  nodes.push(a2n);
  const a2 = { ...a!, node: a2n, name: "A2" } as Peer;
  const [ob, oc] = [await nodeIdOf(b!), await nodeIdOf(c!)];
  const before = await heldBy(a!), seqBefore = await nextSeqOf(a!), haveBefore = await onNode(a!.node, () => readHave(a!.ws));
  return { a: a!, b: b!, c: c!, a2, writers: [ob, oc] as const, before, seqBefore, haveBefore };
}

const EVERY_PAIR = (a: Peer, b: Peer, c: Peer) => [[a, b], [a, c], [b, a], [b, c], [c, a], [c, b]] as const;

/** The setting is what it says: both origins number from 1 (the same numbers under two origins), their clock readings alternate, and some unit holds both (concurrent writes). */
function expectInterleaved(carried: Stamp[], writers: readonly string[]): void {
  const seqsOf = (o: string) => new Set(carried.filter((s) => s.origin === o).map((s) => s.seq));
  const [sb, sc] = [seqsOf(writers[0]!), seqsOf(writers[1]!)];
  expect([...sb].filter((n) => sc.has(n)).length, "B and C share sequence numbers").toBeGreaterThan(3);
  expect(alternations(carried, writers), "B's and C's clock readings alternate").toBeGreaterThan(4);
  const units = new Map<string, Set<string>>();
  for (const s of carried) if (writers.includes(s.origin)) units.set(unitOf(s), (units.get(unitOf(s)) ?? new Set()).add(s.origin));
  expect([...units.values()].filter((o) => o.size === 2).length, "a unit written by both B and C").toBeGreaterThan(0);
}

describe.skipIf(!isTestDatabase())("a received change bundle keeps the stamps it carries exactly as sent", () => {
  it("two writers' bundles, shuffled, taken directly in the later writer's order: every stamp is kept as sent, none lost, none made up; the same as taking them in order", async () => {
    const { a, b, c, a2, writers, before, seqBefore, haveBefore } = await setUp(7101);
    const [fromB, fromC] = [await bundleFor(b, a), await bundleFor(c, a)]; // both read before either is taken
    expectInterleaved([...carriedBy(fromB), ...carriedBy(fromC)], writers);
    const delivered = [outOfOrder(fromC, 1), outOfOrder(fromB, 2)];
    for (const bundle of delivered) expect((await take(a, bundle)).rejected).toEqual([]);
    expect(await checkKept(a, before, seqBefore, haveBefore, delivered, writers)).toEqual([]);
    // in order (B first, as read) on the copy: the same stamps and heads
    await take(a2, fromB); await take(a2, fromC);
    await expectSame(a, a2, "shuffled C-then-B against in-order B-then-C");
    // and once everyone has exchanged (A's own writes, its modules switched on, have not reached B and C yet), every node holds the same stamps
    await settleOver([a, b, c], EVERY_PAIR(a, b, c));
    await expectSame(a, b, "A and B"); await expectSame(a, c, "A and C");
  }, 400_000);

  it("one bundle relayed by C that carries B's and C's writes, shuffled: every stamp is kept as sent, none lost, none made up", async () => {
    const { a, b, c, a2, writers, before, seqBefore, haveBefore } = await setUp(7202);
    await exchange(b, c); // C now holds B's writes beside its own
    const relayed = await bundleFor(c, a);
    expectInterleaved(carriedBy(relayed), writers);
    const delivered = outOfOrder(relayed, 3);
    expect((await take(a, delivered)).rejected).toEqual([]);
    expect(await checkKept(a, before, seqBefore, haveBefore, [delivered], writers)).toEqual([]);
    await take(a2, relayed);
    await expectSame(a, a2, "shuffled against in order");
    await settleOver([a, b, c], EVERY_PAIR(a, b, c));
    await expectSame(a, b, "A and B"); await expectSame(a, c, "A and C");
  }, 400_000);

  it("negative control: a receiver that renumbered one stamp, moved one clock reading, or dropped one stamp is caught, each by name", async () => {
    const { a, c, writers, before, seqBefore, haveBefore } = await setUp(7303);
    const oc = writers[1];
    const bundle = await bundleFor(c, a);
    await take(a, bundle);
    expect(await checkKept(a, before, seqBefore, haveBefore, [bundle], writers)).toEqual([]);
    // what a receiver that does not keep stamps as received would have stored, written straight into a copy of A (A itself stays sound for the ending every
    // bundle test has, helpers/stampedEnding.ts): each change on another of C's stamps (the nth)
    const copy = await RealNode.open("a-tampered", a.node!);
    nodes.push(copy);
    const tampered = { ...a, node: copy, name: "A tampered" } as Peer;
    const problems = () => checkKept(tampered, before, seqBefore, haveBefore, [bundle], writers);
    const onStampOfC = (nth: number, change: string) => onNode(copy, () => q(
      `${change} WHERE ctid = (SELECT ctid FROM sync_stamps WHERE workspace_id = $1 AND origin = $2 AND seq < 100000 ORDER BY seq, table_name, row_key, field OFFSET ${nth} LIMIT 1)`, [tampered.ws, oc]));
    await onStampOfC(0, `UPDATE sync_stamps SET seq = seq + 100000`);
    const renumbered = await problems();
    expect(renumbered.filter((p) => p.startsWith("invented: ")).length, JSON.stringify(renumbered)).toBe(1);
    expect(renumbered.filter((p) => p.startsWith("lost: ")).length, JSON.stringify(renumbered)).toBe(1);
    await onStampOfC(1, `UPDATE sync_stamps SET hlc_counter = hlc_counter + 1`);
    const moved = await problems();
    expect(moved.filter((p) => p.startsWith("changed: ")).length, JSON.stringify(moved)).toBe(1);
    await onStampOfC(2, `DELETE FROM sync_stamps`);
    const dropped = await problems();
    expect(dropped.filter((p) => p.startsWith("lost: ")).length, JSON.stringify(dropped)).toBe(2);
  }, 400_000);
});
