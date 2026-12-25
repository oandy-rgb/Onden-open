// What a batch costs engine B, measured in work done and not in time: V8 counts how often every block of the merge code ran, which does not
// depend on the walker's own counter. So a loop or a list the counter forgot shows up here, on shapes nobody thought of.

import { Session } from "node:inspector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REPLICA_LIMITS, Walker, type EditOp, type LiveEdit } from "@onden/markdown/replay";
import { PROPS_SEED } from "../../test/helpers/propsConfig.js";
import { createRoomEngine } from "./engine.js";
import { ROOM_LIMITS } from "./limits.js";

const inspector = new Session();
const post = <T>(method: string, params?: object) =>
  new Promise<T>((resolve, reject) => { inspector.post(method, params, (error, result) => (error ? reject(error) : resolve(result as T))); });
type Coverage = { result: { url: string; functions: { ranges: { count: number }[] }[] }[] };

/** How many blocks of the merge code ran since the last call. */
async function blocksRun(): Promise<number> {
  const { result } = await post<Coverage>("Profiler.takePreciseCoverage");
  let n = 0;
  for (const script of result) {
    if (!/markdown\/(src|dist)\/replay\//.test(script.url)) continue;
    for (const f of script.functions) for (const range of f.ranges) n += range.count;
  }
  return n;
}

beforeAll(async () => {
  inspector.connect();
  await post("Profiler.enable");
  await post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
});
afterAll(async () => {
  await post("Profiler.stopPreciseCoverage");
  inspector.disconnect();
});

// What the walker itself counted, summed over every walker (moving the window replays its newest edits in a new one).
let counted = 0;
const walker = Walker.prototype as unknown as { charge(cost: number): void };
const charge = walker.charge;
walker.charge = function (this: unknown, cost: number) { counted += cost; charge.call(this, cost); };
afterAll(() => { walker.charge = charge; });

/** The most a batch may be counted: its own budget, and, where the window moves after it, reading the text at the new start and replaying what
 *  came after. A refused batch is taken back, never made up for by replaying the window. */
const MOST_COUNTED = ROOM_LIMITS.batchWork + 2 * REPLICA_LIMITS.replay;
/** Blocks of the merge code that one counted unit may stand for, and what a batch runs whatever it counts. A loop the counter does not see makes
 *  the blocks run past this. */
const BLOCKS_PER_UNIT = 30, BLOCKS_ANYWAY = 500_000;

const edit = (id: string, parents: string[], ...ops: EditOp[]): LiveEdit => ({ id, parents, ops });

function room(text: string) {
  const e = createRoomEngine("eg-walker", text, { maxLength: 10_000_000 });
  const made = new Map<string, number>(), ids: string[] = [];
  let dearest = 0, mostCounted = 0, perUnit = 0, refused = 0;
  return {
    e, ids,
    next: (who: string) => (made.get(who) ?? 0) + 1,
    get dearest() { return dearest; },
    /** The batch with the most counted, and the one whose blocks its count explains least. */
    get mostCounted() { return mostCounted; },
    get perUnit() { return perUnit; },
    get refused() { return refused; },
    async send(who: string, sent: LiveEdit[]) {
      await blocksRun();
      counted = 0;
      const result = e.receive(e.version, who, sent);
      const blocks = await blocksRun();
      dearest = Math.max(dearest, blocks);
      mostCounted = Math.max(mostCounted, counted);
      perUnit = Math.max(perUnit, (blocks - BLOCKS_ANYWAY) / Math.max(1, counted));
      if (result.ok) { made.set(who, (made.get(who) ?? 0) + sent.length); ids.push(...sent.map((s) => s.id)); } else refused++;
      return result;
    },
  };
}

const heads = (history: { edits: LiveEdit[] }) => {
  const named = new Set(history.edits.flatMap((e) => e.parents));
  return history.edits.map((e) => e.id).filter((id) => !named.has(id));
};

function bounded(r: ReturnType<typeof room>, shape = "") {
  expect(r.mostCounted, shape).toBeLessThan(MOST_COUNTED);
  expect(r.perUnit, shape).toBeLessThan(BLOCKS_PER_UNIT);
}

describe("engine B: what one batch can cost, in work done", () => {
  it("counts the blocks of the merge code at all", async () => {
    const r = room("x\n");
    await r.send("c1", [edit("c1:1", [], [0, 0, "abc"])]);
    expect(r.dearest).toBeGreaterThan(5);
  });

  // Found in review (#3172): one writer's two chains that never meet, every edit naming 64 older ones of its own chain. Taking the next edit means
  // switching sides: a walk back over one whole chain and along the other, reading all 64 parents of every step of both.
  it("two chains that never meet, every edit naming 64 older ones of its own", async () => {
    const r = room("x\n");
    const chains: string[][] = [[], []];
    let last = "ok";
    for (let batch = 0; batch < 12; batch++) {
      const first = r.next("c1");
      const sent = Array.from({ length: 70 }, (_, i) => {
        const chain = chains[i % 2]!;
        const next = edit(`c1:${first + i}`, chain.slice(-64), [0, 0, "y"]);
        chain.push(next.id);
        return next;
      });
      const result = await r.send("c1", sent);
      if (!result.ok) { last = result.reason; break; }
    }
    process.stdout.write(`[collab B cost] two chains of 64 parents: dearest batch ${r.dearest} blocks (${r.perUnit.toFixed(1)} a counted unit), ${r.ids.length} edits taken, then ${last}\n`);
    bounded(r);
    expect(last).toBe("too_large");
  }, 120_000);

  // Many small inserts, then large deletes of the old text: every cut of the old text is a new run filed before all the inserted ones.
  it("many small inserts and then deletes all over the old text", async () => {
    const r = room(("a".repeat(79) + "\n").repeat(5_000));
    for (let n = 0; n < 6; n++) {
      await r.send("c1", [edit(`c1:${r.next("c1")}`, r.ids.slice(-1), ...Array.from({ length: 4_000 }, (_, i) => [i * 40 + n, 0, "z"] as EditOp))]);
    }
    await r.send("c1", [edit(`c1:${r.next("c1")}`, r.ids.slice(-1), ...Array.from({ length: 4_000 }, (_, i) => [i * 50 + 7, 3, ""] as EditOp))]);
    process.stdout.write(`[collab B cost] inserts then deletes: dearest batch ${r.dearest} blocks (${r.perUnit.toFixed(1)} a counted unit), ${r.refused} refused\n`);
    expect(r.ids.length).toBeGreaterThan(3);
    bounded(r);
  }, 120_000);

  // Found in review (#3172): 130 bytes stopped the server for a third of a second, because any refusal rebuilt the window. One editor keeps 31
  // chains that never meet until the window holds all the work it may; then small requests, each refused.
  it("a refused batch costs what it did, not a replay of the window it was refused from", async () => {
    const r = room("x\n");
    const tips: (string | undefined)[] = Array.from({ length: 31 }, () => undefined);
    for (let batch = 0, going = true; going && batch < 80; batch++) {
      const first = r.next("c1");
      const sent = Array.from({ length: 62 }, (_, i) => {
        const next = edit(`c1:${first + i}`, tips[i % 31] ? [tips[i % 31]!] : [], [0, 0, "y"]);
        tips[i % 31] = next.id;
        return next;
      });
      going = (await r.send("c1", sent)).ok;
    }
    expect(r.refused).toBe(1);
    const held = r.e.history()!.edits.length;
    expect(held).toBeGreaterThan(1_000);
    // refused on its names alone: nothing is walked
    await blocksRun();
    counted = 0;
    expect(r.e.receive(r.e.version, "c2", [edit("c2:1", ["nobody:1"], [0, 0, "z"])])).toMatchObject({ ok: false });
    const unknown = { counted, blocks: await blocksRun() };
    // refused after one good edit was walked (the second does not fit): the one edit is what it costs
    const newest = r.e.history()!.edits.at(-1)!.id;
    counted = 0;
    expect(r.e.receive(r.e.version, "c2", [edit("c2:1", [newest], [0, 0, "z"]), edit("c2:2", ["c2:1"], [9_999_999, 0, "z"])])).toMatchObject({ ok: false, reason: "bad_changes" });
    const unfit = { counted, blocks: await blocksRun() };
    process.stdout.write(`[collab B cost] refused from a window of ${held}: unknown parent ${JSON.stringify(unknown)}, unfit ${JSON.stringify(unfit)}\n`);
    expect(unknown.counted).toBe(0);
    // (rebuilding this window runs tens of millions of blocks and counts millions)
    expect(unknown.blocks).toBeLessThan(BLOCKS_ANYWAY);
    expect(unfit.counted).toBeLessThan(REPLICA_LIMITS.work / 20);
    expect(unfit.blocks).toBeLessThan(2 * BLOCKS_ANYWAY);
    expect(r.e.history()!.edits.length).toBe(held);
  }, 120_000);

  // And the accepted one that did the same: the merge of all those chains is a new start for the window, which replayed all before it.
  it("merging everything costs the merge, not a replay of the window before it", async () => {
    const r = room("x\n");
    const tips: (string | undefined)[] = Array.from({ length: 31 }, () => undefined);
    for (let batch = 0; batch < 80 && r.refused === 0; batch++) {
      const first = r.next("c1");
      await r.send("c1", Array.from({ length: 62 }, (_, i) => {
        const next = edit(`c1:${first + i}`, tips[i % 31] ? [tips[i % 31]!] : [], [0, 0, "y"]);
        tips[i % 31] = next.id;
        return next;
      }));
    }
    const text = r.e.doc.toString();
    await blocksRun();
    counted = 0;
    expect(r.e.receive(r.e.version, "c2", [edit("c2:1", heads(r.e.history()!), [0, 0, "all "])])).toMatchObject({ ok: true });
    expect(counted).toBeLessThan(MOST_COUNTED);
    expect(r.e.history()).toMatchObject({ base: "all " + text, edits: [], heads: ["c2:1"] });
  }, 120_000);

  // Rounds of edits all made on one edit and merged by the next round, edits going back to the oldest one an edit may still reach and merging
  // again (each rewinds the window and replays it), and thousands of scattered entries made on the window's start (refused).
  it.each([
    ["rounds of concurrent edits at one point", "x\n", 30, (ids: string[], i: number, prev: (n: number) => string | undefined) => (i === 0 ? ids.slice(-29) : [prev(i)]), 1],
    ["back and forth across the window", "x\n", 200, (ids: string[], i: number, prev: (n: number) => string | undefined) => (i % 2 ? [ids[Math.max(0, ids.length - 500)]] : [prev(1), prev(2)]), 1],
    ["scattered entries on the window's start", ("a".repeat(59) + "\n").repeat(2000), 1, (ids: string[]) => [ids[0]], 4_990],
  ] as const)("%s", async (name, base, edits, parentsOf, entries) => {
    const r = room(base);
    for (let batch = 0; batch < 40; batch++) {
      const who = `c${1 + (batch % 2)}`, first = r.next(who);
      const own = Array.from({ length: edits }, (_, i) => `${who}:${first + i}`);
      await r.send(who, own.map((id, i) => {
        // `prev(n)`: the edit n back from this one
        const parents = parentsOf(r.ids, i, (n) => [...r.ids, ...own.slice(0, i)].at(-n)).filter((p): p is string => !!p);
        return edit(id, parents, ...Array.from({ length: entries }, (_, k) => [k * 24, entries > 1 ? 1 : 0, "q"] as EditOp));
      }));
    }
    process.stdout.write(`[collab B cost] ${name}: dearest batch ${r.dearest} blocks (${r.perUnit.toFixed(1)} a counted unit), ${r.ids.length} edits taken, ${r.refused} refused\n`);
    expect(r.ids.length).toBeGreaterThan(0);
    bounded(r);
  }, 120_000);

  it("random bad shapes: any parents (old, repeated, many, none), any entries, several writers", async () => {
    let dearest = 0, taken = 0, worstPerUnit = 0;
    // Rounds go on until enough was taken for the shapes to have grown: how much one round takes depends on its seed.
    const rounds = Number(process.env.SEEDS ?? 12);
    for (let round = 0; round < rounds || (taken <= 1_000 && round < 10 * rounds); round++) {
      let a = (PROPS_SEED + round) >>> 0;
      const rnd = (n: number) => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
      };
      const r = room("abcdefgh\n".repeat(1 + rnd(2_000)));
      const writers = 1 + rnd(6), edits = [1, 5, 40, 200][rnd(4)]!, entries = [1, 3, 20, 400][rnd(4)]!;
      const parents = [0, 1, 2, 64][rnd(4)]!, reach = [1, 70, 500][rnd(3)]!, text = ["q", "quite a long piece of text ", ""][rnd(3)]!;
      for (let batch = 0; batch < 12; batch++) {
        const who = `c${1 + rnd(writers)}`, first = r.next(who), own: string[] = [];
        const sent = Array.from({ length: edits }, (_, i) => {
          const known = [...r.ids.slice(-reach), ...own];
          const named = Array.from({ length: Math.min(parents, known.length) }, () => known[rnd(known.length)]!);
          // mostly one of them is the newest edit, so that the room's limit on heads does not end the shape before it has grown
          if (rnd(20) > 0 && known.length > 0 && parents > 0) named[0] = known.at(-1)!;
          // and the first of a batch merges whatever was left standing
          if (i === 0) named.push(...(r.e.history()!.edits.length > 0 ? heads(r.e.history()!) : []));
          const length = r.e.doc.length;
          const count = Math.min(entries, Math.floor(ROOM_LIMITS.batchSections / edits) - 1);
          let at = rnd(3);
          const ops: EditOp[] = [];
          for (let k = 0; k < count && at < length / 2; k++) {
            const del = text === "" || rnd(4) === 0 ? 1 + rnd(3) : 0;
            ops.push([at, del, text]);
            at += del + rnd(3);
          }
          const next = edit(`${who}:${first + i}`, named, ...(ops.length ? ops : [[0, 0, "q"] as EditOp]));
          own.push(next.id);
          return next;
        });
        await r.send(who, sent);
      }
      bounded(r, `seed ${PROPS_SEED + round}: ${JSON.stringify({ writers, edits, entries, parents, reach, text })}`);
      worstPerUnit = Math.max(worstPerUnit, r.perUnit);
      dearest = Math.max(dearest, r.dearest);
      taken += r.ids.length;
    }
    expect(taken).toBeGreaterThan(1_000);
    process.stdout.write(`[collab B cost] random bad shapes: dearest batch ${dearest} blocks, ${taken} edits taken, ${worstPerUnit.toFixed(1)} blocks a unit\n`);
  }, 300_000);

  it("a writer who makes many heads cannot stop the others from typing", async () => {
    const r = room("x\n");
    for (let i = 1; i <= 70; i++) await r.send("c1", [edit(`c1:${r.next("c1")}`, [], [0, 0, "y"])]);
    // what an honest editor does next: everything it has not seen built on, all of it its parents
    expect(await r.send("c2", [edit("c2:1", heads(r.e.history()!), [0, 0, "honest "])])).toMatchObject({ ok: true });
    expect(r.e.doc.toString().startsWith("honest ")).toBe(true);
  });
});
