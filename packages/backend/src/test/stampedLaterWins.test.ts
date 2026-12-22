// A table whose units keep only the later of two writes that had not seen each other (spine/stampedMerge/unit.ts settleHeads, `later-wins`; dbUnits.ts RowSource
// `conflicts`, today rss_seen). The pure core only; the database end is test/rssSeenTravels.integration.test.ts. Each claim has its negative control (the same writes
// under `keep`, every table's default, keep the loser as a conflict).
import { PROPS_SEED } from "./helpers/propsConfig.js";
import { describe, expect, it } from "vitest";
import { type ConflictRules, type Store, STAR, createRow, deleteRow, effectiveUnit, mergeStore, parseAddress, rescue, rowOf, storeText, writeField } from "../spine/stampedMerge/store.js";
import { type Cell, type ConflictRule, type Stamp, type Unit, conflictsOf, mergeUnit, ruleOfField, settleHeads, writeUnit } from "../spine/stampedMerge/unit.js";
import { UNIT_SOURCES } from "../spine/stampedMerge/dbUnits.js";
/** A unit's rule as dbUnits.ts reads it (its `conflictRuleOf`): the table's setting, read per unit by unit.ts ruleOfField. */
const conflictRuleOf = (label: string, field: string) => ruleOfField(UNIT_SOURCES.find((u) => u.label === label)?.conflicts, field);
import { makeRng } from "./helpers/distSim/rng.js";

const T0 = 1_700_000_000_000;
const st = (origin: string, seq: number, wall: number): Stamp => ({ origin, seq, wall, counter: 0, author: origin, device: null });
const mark = (seen: boolean, at: string) => JSON.stringify({ seen, seen_at: at });
/** The rules the database end uses (dbUnits.ts conflictRuleOf): rss_seen keeps the later write, every other table every head. */
const DB_RULES: ConflictRules = conflictRuleOf;
const KEEP: ConflictRules = () => "keep";
const SEEN = { table: "rss_seen", row: "feed/person/guid-1" };
const field = { ...SEEN, field: "seen" };

/** Phone marks the article seen; the desktop, not having seen that, marks it unseen again (proposal rss-seen-sync §6 question 2). */
function contradiction(): { phone: Store; desktop: Store } {
  const made = createRow(new Map(), SEEN, st("origin", 1, T0), { seen: mark(true, "2026-12-01T00:00:00Z") });
  return {
    phone: writeField(made, field, st("phone", 1, T0 + 10), { value: mark(true, "2026-12-02T00:00:00Z") }, "person", DB_RULES),
    desktop: writeField(made, field, st("desktop", 1, T0 + 20), { value: mark(false, "2026-12-02T00:00:01Z") }, "person", DB_RULES),
  };
}

describe("settleHeads: one rule, read by the pure core and the database end", () => {
  const a: Cell = { stamp: st("a", 1, T0 + 1), saw: {}, deleted: false, value: "x" };
  const b: Cell = { stamp: st("b", 1, T0 + 2), saw: {}, deleted: false, value: "y" };
  it("later-wins keeps the winner only; keep keeps every head; a single head is unchanged either way", () => {
    expect(settleHeads([b, a], "later-wins")).toEqual([b]);
    expect(settleHeads([b, a], "keep")).toEqual([b, a]);
    expect(settleHeads([b], "later-wins")).toEqual([b]);
  });
  // a note made again under its id over a permanent delete (a day note put back, derivedIdsRemade.integration.test.ts): the node that took the new generation must
  // hold the old generation's write of a later-wins unit (a note's `touched`) as the node that made it does, so later-wins settles within a generation only
  it("later-wins keeps the winner of each generation, never a write of one generation against another's; control: within one generation the loser goes", () => {
    const now2: Cell = { stamp: st("c", 1, T0 + 9), saw: {}, deleted: false, value: "z", gen: 2 };
    const lost2: Cell = { stamp: st("d", 1, T0 + 5), saw: {}, deleted: false, value: "w", gen: 2 };
    expect(settleHeads([now2, b, a], "later-wins")).toEqual([now2, b]);
    expect(settleHeads([b, now2], "later-wins"), "the shown generation first, as dbUnits.ts shownGenerationFirst puts it").toEqual([b, now2]);
    expect(settleHeads([now2, lost2, b, a], "later-wins")).toEqual([now2, b]);
    expect(mergeUnit([b], [now2], undefined, "later-wins").unit).toEqual([now2, b]);
    expect(mergeUnit([now2], [b], undefined, "later-wins").unit).toEqual([now2, b]);
  });
  it("rss_seen is the one table the database end settles so (dbUnits.ts conflictRuleOf)", () => {
    expect(conflictRuleOf("rss_seen", "seen")).toBe("later-wins");
    expect(conflictRuleOf("rss_mutes", "keyword")).toBe("keep");
  });
  it("mergeUnit: two writes that had not seen each other, either way round: the later is the unit, no conflict, no loser; a system write is not held back", () => {
    for (const [local, incoming] of [[[a], [b]], [[b], [a]]] as const) {
      const r = mergeUnit(local, incoming, undefined, "later-wins");
      expect(r.unit).toEqual([b]);
      expect(r.outcome).not.toBe("conflict");
      expect(r.losers).toEqual([]);
      expect(conflictsOf(r.unit)).toEqual([]);
      const sys = writeUnit(r.unit, st("sweep", 1, T0 + 3), { deleted: true }, "system");
      expect(sys).not.toBe(r.unit); // taken, not refused
    }
  });
  it("negative control: under keep the same writes are a conflict, and a system write waits", () => {
    const r = mergeUnit([a], [b]);
    expect(r.outcome).toBe("conflict");
    expect(r.unit).toHaveLength(2);
    expect(writeUnit(r.unit, st("sweep", 1, T0 + 3), { deleted: true }, "system")).toBe(r.unit);
  });
});

describe("a store with a later-wins table (rss_seen), two nodes contradicting each other", () => {
  it("both arrival orders give the same store, every unit of the table shows one head, and the later write is the value", () => {
    const { phone, desktop } = contradiction();
    const one = mergeStore(phone, desktop, undefined, DB_RULES), two = mergeStore(desktop, phone, undefined, DB_RULES);
    expect(storeText(one.store)).toBe(storeText(two.store));
    // the store keeps both heads and the field shows the later (store.ts header: the rule is a view there; the database settles when it stores)
    for (const key of one.store.keys()) if (key.startsWith("rss_seen") && parseAddress(key).field !== STAR) expect(effectiveUnit(one.store, parseAddress(key), DB_RULES), key).toHaveLength(1);
    expect(effectiveUnit(one.store, field, DB_RULES)).toEqual([expect.objectContaining({ value: mark(false, "2026-12-02T00:00:01Z") })]);
    expect(one.events.some((e) => e.result.losers.length > 0) || two.events.some((e) => e.result.losers.length > 0)).toBe(false);
  });
  it("negative control: without the setting the same writes keep the loser as a conflict head", () => {
    const { phone, desktop } = contradiction();
    const merged = mergeStore(phone, desktop, undefined, KEEP).store;
    const unit = effectiveUnit(merged, field, KEEP)!;
    expect(unit).toHaveLength(2);
    expect(conflictsOf(unit)).toHaveLength(1);
  });
  it("two nodes that each make the mark first (the same row twice): one generation made twice, one value, in both orders", () => {
    const phone = createRow(new Map(), SEEN, st("phone", 1, T0 + 1), { seen: mark(true, "2026-12-01T00:00:00Z") });
    const desktop = createRow(new Map(), SEEN, st("desktop", 1, T0 + 2), { seen: mark(false, "2026-12-01T00:00:01Z") });
    const one = mergeStore(phone, desktop, undefined, DB_RULES).store, two = mergeStore(desktop, phone, undefined, DB_RULES).store;
    expect(storeText(one)).toBe(storeText(two));
    const view = rowOf(one, SEEN.table, SEEN.row, DB_RULES);
    expect(view.star!.map((c) => [c.gen, c.deleted])).toEqual([[1, false], [1, false]]); // every life event is kept (store.ts header); both made generation 1
    expect(view.fields.get("seen")).toEqual([expect.objectContaining({ value: mark(false, "2026-12-01T00:00:01Z") })]);
    // negative control: both creations stay, and the field follows both
    expect(effectiveUnit(mergeStore(phone, desktop, undefined, KEEP).store, field, KEEP)).toHaveLength(2);
  });
  it("a dropped head that a write which had seen only it extends: every node still ends the same (the later of all the writes)", () => {
    const { phone, desktop } = contradiction(); // phone at +10, desktop at +20
    const centre = mergeStore(phone, desktop, undefined, DB_RULES).store; // the phone's write is dropped here
    // the phone, having seen only its own write, writes again, before (+15) or after (+30) the desktop's clock
    for (const wall of [T0 + 15, T0 + 30]) {
      const again = writeField(phone, field, st("phone", 2, wall), { value: mark(true, `again ${wall}`) }, "person", DB_RULES);
      const a = mergeStore(centre, again, undefined, DB_RULES).store, b = mergeStore(mergeStore(again, desktop, undefined, DB_RULES).store, centre, undefined, DB_RULES).store;
      expect(storeText(a), `phone again at ${wall - T0}`).toBe(storeText(b));
      const win = effectiveUnit(a, field, DB_RULES)!;
      expect(win).toHaveLength(1);
      expect(win[0]!.stamp.origin).toBe(wall > T0 + 20 ? "phone" : "desktop");
    }
  });
  it("a write on top of the shown winner has seen the loser too: after it the store holds one head, and a later delete that had seen none of it rescues nothing that was never shown", () => {
    const { phone, desktop } = contradiction();
    const centre = mergeStore(phone, desktop, undefined, DB_RULES).store;
    const after = writeField(centre, field, st("centre", 1, T0 + 30), { value: mark(true, "2026-12-03T00:00:00Z") }, "person", DB_RULES);
    // every head, not the view: the loser (phone's) must be covered by the new write
    expect(effectiveUnit(after, field)!.map((c) => c.stamp.origin)).toEqual(["centre"]);
    // a node that only ever held the creation deletes the row; the centre's write arrives: only the centre's own write is left for the person, never the phone's
    const deleter = deleteRow(createRow(new Map(), SEEN, st("origin", 1, T0), { seen: mark(true, "2026-12-01T00:00:00Z") }), SEEN, st("other", 1, T0 + 40));
    const met = mergeStore(after, deleter, undefined, DB_RULES).store;
    expect(rescue(met, SEEN.table, SEEN.row).map((x) => x.cell.stamp.origin)).toEqual(["centre"]);
  });
});

/** Random histories of `nodes` nodes on two marks of a later-wins table: each node makes, changes or deletes a mark and now and then takes another node's store.
 *  At the end every node takes every other's (in an order of its own): all hold the same store, each unit one head, and it is the store of all the writes at once. */
function laterWinsConverges(seed: number, nodes = 3, rule: ConflictRule = "later-wins"): { same: boolean; maxHeads: number } {
  const rng = makeRng(seed);
  const rules: ConflictRules = (t) => (t === "rss_seen" ? rule : "keep");
  const rows = ["f/p/g1", "f/p/g2"];
  let stores: Store[] = Array.from({ length: nodes }, () => new Map());
  const seq = Array.from({ length: nodes }, () => 0);
  let clock = T0;
  for (let step = 0; step < 14; step++) {
    const n = rng.int(nodes), row = rows[rng.int(rows.length)]!, s = st(`n${n}`, ++seq[n]!, clock += 1 + rng.int(3));
    const a = { table: "rss_seen", row }, store = stores[n]!;
    const exists = rowOf(store, a.table, a.row, rules).exists, op = rng.int(10);
    stores[n] = !exists ? createRow(store, a, s, { seen: mark(op % 2 === 0, `t${clock}`) })
      : op < 7 ? writeField(store, { ...a, field: "seen" }, s, { value: mark(op % 2 === 0, `t${clock}`) }, "person", rules)
      : deleteRow(store, a, s);
    if (rng.chance(0.4)) { const from = rng.int(nodes); stores[n] = mergeStore(stores[n]!, stores[from]!, undefined, rules).store; }
  }
  const all = stores.reduce((acc, s) => mergeStore(acc, s, undefined, rules).store, new Map() as Store);
  stores = stores.map((s, i) => {
    let out = s;
    for (const j of [...Array(nodes).keys()].sort(() => (rng.chance(0.5) ? 1 : -1))) if (j !== i) out = mergeStore(out, stores[j]!, undefined, rules).store;
    return out;
  });
  const texts = new Set([...stores, all].map(storeText));
  // the heads a field shows (store.ts keeps every head and the rule is a view; a row's life events are all kept)
  const maxHeads = Math.max(...stores.flatMap((s) => [...s.keys()].filter((k) => parseAddress(k).field !== STAR).map((k) => effectiveUnit(s, parseAddress(k), rules)?.length ?? 0)));
  return { same: texts.size === 1, maxHeads };
}

describe("later-wins, random histories of three nodes (a mark made, changed, deleted, made again; partial exchanges; heads dropped and extended)", () => {
  it("every node ends with the store of all the writes, one head per unit, whatever the order", () => {
    for (let seed = PROPS_SEED; seed < PROPS_SEED + 300; seed++) {
      const r = laterWinsConverges(seed);
      expect(r.same, `seed ${seed}`).toBe(true);
      expect(r.maxHeads, `seed ${seed}`).toBeLessThanOrEqual(1); // 0: every row ended up deleted for good
    }
  });
  it("negative control: under keep the same histories leave more than one head somewhere (the conflicts later-wins drops)", () => {
    let seen = 0;
    for (let seed = PROPS_SEED; seed < PROPS_SEED + 300; seed++) if (laterWinsConverges(seed, 3, "keep").maxHeads > 1) seen++;
    expect(seen).toBeGreaterThan(0);
  });
});
