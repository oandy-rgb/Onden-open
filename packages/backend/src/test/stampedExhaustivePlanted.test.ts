// The negative controls of the permanent-delete redesign (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §6.2 controls 1–4, 9 and 10, §6.6 the
// controls of its first, second and fourth cases and of the fifth's view half; controls 11, 12 and the sixth case are batch 7's, with `acked` and compaction;
// and two on `parts`, below): each plants ONE wrong rule into the generations of the merge core (spine/stampedMerge/life.ts, through vitest's module mock: no
// production code is changed; store.ts calls these functions across the module boundary, so the mock reaches every use) and the exhaustive walk of
// stampedExhaustive.test.ts (whole messages; or every unit of a change delivered on its own with every step checked), or the fixed case, must go red. With no plant the same walk is green (stampedExhaustive.test.ts), so a red here is the plant's.
// The walk stops at the first failing interleaving. Pure memory; no database.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Cell, Saw, Unit } from "../spine/stampedMerge/unit.js";
import type { GenerationFacts } from "../spine/stampedMerge/life.js";

type LifePlant = "1-life-by-clock" | "2-old-generation-shown" | "3-rescue-not-kept" | "4-seen-one-number-per-origin" | "9-dismissed-by-dot" | "6.6-dismiss-only-the-chosen"
  | "10-seen-dots-not-fields" | "6.6-dismiss-on-a-live-generation" | "parts-creation-per-field" | "whole-on-any-piece";
/** `dots`: the key plant 10 keeps its set of dots under in a delete's `seen` (no field is named so). */
const plant = vi.hoisted(() => ({ bug: null as string | null, dots: "\u0000dots" }));
vi.mock("../spine/stampedMerge/life.js", async (original) => {
  const real = await original<typeof import("../spine/stampedMerge/life.js")>();
  const unit = await import("../spine/stampedMerge/unit.js");
  const join = (saws: readonly Saw[]): Saw => { const o: Record<string, number> = {}; for (const s of saws) for (const [k, n] of Object.entries(s)) o[k] = Math.max(o[k] ?? -1, n); return o; };
  return {
    ...real,
    // 1: a row's life is the life of its latest event by clock, not the largest (a creation stamped after a delete it never saw brings the row back)
    lifeOfRow: (star: Unit | undefined) => {
      if (plant.bug !== "1-life-by-clock") return real.lifeOfRow(star);
      const latest = star?.length ? unit.inWinnerOrder(star)[0]! : undefined;
      return latest ? 2 * unit.cellGeneration(latest) - (latest.deleted ? 0 : 1) : 0;
    },
    // 2: a write of an earlier generation shows in a later one (what #2019 re-sent rows did)
    shownIn: (c: Pick<Cell, "gen">, gen: number) => (plant.bug === "2-old-generation-shown" ? unit.cellGeneration(c) <= gen : real.shownIn(c, gen)),
    // 10: what a delete held is a set of dots, not of (dot, field): every head's dot and the dots its `saw` names, of every field together, under one key no
    // field has (the old form of §2.11 `seen`). isEnded below asks it of every cell.
    heldOfHeads: (fields: Iterable<readonly [string, Unit]>) => {
      const list = [...fields];
      if (plant.bug !== "10-seen-dots-not-fields") return real.heldOfHeads(list);
      const dots: Record<string, number> = {};
      for (const [, heads] of list) for (const h of heads) { dots[unit.stampKey(h.stamp)] = 0; for (const [o, n] of Object.entries(h.saw)) dots[`${o}:${n}`] = 0; }
      return { ...real.heldOfHeads(list), [plant.dots]: dots };
    },
    isEnded: (facts: GenerationFacts, field: string, c: Cell) => {
      const gen = unit.cellGeneration(c);
      const dead = facts.life >= 2 * gen;
      const setAside = facts.dismissed.some((d) => d.gen === gen && d.field === field && unit.sawHolds(d.saw, c));
      switch (plant.bug) {
        case "10-seen-dots-not-fields": return dead && (facts.seen(gen)[plant.dots]?.[unit.stampKey(c.stamp)] !== undefined || setAside);
        // §6.6 fifth case: a set-aside ends its cells without asking whether their generation is dead on this node (it may not have the delete yet)
        case "6.6-dismiss-on-a-live-generation": return setAside || real.isEnded(facts, field, c);
        // 3: a dead generation's writes are all dropped: nothing is rescued
        case "3-rescue-not-kept": return dead;
        // 4: what a delete held is one number per origin for the whole row (issue #2212): a later write of a node held in one field ends its earlier write in another
        case "4-seen-one-number-per-origin": return dead && (unit.sawHolds(join(Object.values(facts.seen(gen))), c) || facts.dismissed.some((d) => d.gen === gen && d.field === field && unit.sawHolds(d.saw, c)));
        // 9: a set-aside names writes, not cells: setting aside one field of a write ends its other fields too
        case "9-dismissed-by-dot": return dead && ((facts.seen(gen)[field] !== undefined && unit.sawHolds(facts.seen(gen)[field]!, c)) || facts.dismissed.some((d) => d.gen === gen && unit.sawHolds(d.saw, c)));
        default: return real.isEnded(facts, field, c);
      }
    },
    // §6.6: a set-aside records only the chosen cells, not what they had seen of their field (the first draft of §2.11 `dismiss`)
    dismissItemsOf: (chosen: readonly { field: string; cell: Cell }[]): ReturnType<typeof real.dismissItemsOf> => (plant.bug === "6.6-dismiss-only-the-chosen"
      ? chosen.map(({ field, cell }) => ({ gen: unit.cellGeneration(cell), field, saw: { [cell.stamp.origin]: cell.stamp.seq } }))
      : real.dismissItemsOf(chosen)),
  };
});
// `parts` (parts.ts): the count a writer gives its write, and how a node tells it holds a write whole. Neither is a merge rule; checkViewsNow (S3) judges both.
vi.mock("./helpers/stampedSim/parts.js", async (original) => {
  const real = await original<typeof import("./helpers/stampedSim/parts.js")>();
  const { STAR, parseAddress } = await import("../spine/stampedMerge/store.js");
  return {
    ...real,
    // a creation counts 1 and one per field it sets (the reference model's count, where they are cells of their own), though here they travel inside its one `*` cell
    withParts: (store: Store, stamp: Stamp): Store => {
      if (plant.bug !== "parts-creation-per-field") return real.withParts(store, stamp);
      const mine = (c: Cell) => c.stamp.origin === stamp.origin && c.stamp.seq === stamp.seq;
      let parts = 0;
      for (const [key, unit] of store) for (const c of unit) if (mine(c)) parts += parseAddress(key).field === STAR && !c.deleted && c.value !== null && typeof c.value === "object" && !Array.isArray(c.value) ? 1 + Object.keys(c.value).length : 1;
      if (!parts) return store;
      return new Map([...store].map(([key, unit]) => [key, unit.map((c) => (mine(c) ? { ...c, parts } : c))]));
    },
    // a write is held whole once any one of its elements has arrived (§2.8: "收到任一份就算")
    wholeDots: (elements: ReadonlySet<string>, parts: ReadonlySet<string>) => (plant.bug === "whole-on-any-piece"
      ? new Set([...elements].map((e) => e.slice(0, e.indexOf("|"))).filter((dot) => [...parts].some((p) => p.startsWith(`${dot}#`))))
      : real.wholeDots(elements, parts)),
  };
});
import type { Stamp } from "../spine/stampedMerge/unit.js";
import type { Store } from "../spine/stampedMerge/store.js";
import { type NoteAct, describeActs, explore, noteHalf } from "./helpers/stampedSim/exhaustive.js";
import { heads, rescueCaseFive, rescueCaseFour, rescueCaseOne, rescueCaseTwo, rescued } from "./helpers/stampedSim/lifeScenes.js";

afterEach(() => { plant.bug = null; });

describe("§6.2 negative controls: each planted rule turns the exhaustive walk (2 nodes × 5 changes to one note) red", () => {
  const controls: { bug: LifePlant; property: string }[] = [
    { bug: "1-life-by-clock", property: "XS8, XE1: life only grows, nodes holding the same writes agree" },
    { bug: "2-old-generation-shown", property: "XS9: a generation never shows an earlier generation's write" },
    { bug: "3-rescue-not-kept", property: "XS10: a write the deleter had not seen is rescued, not silently gone" },
    { bug: "4-seen-one-number-per-origin", property: "XS3: only what the deleter held is ended (issue #2212's shape, with messages out of order)" },
    { bug: "9-dismissed-by-dot", property: "XS10: setting aside one field of a write keeps its other fields in the list" },
  ];
  for (const { bug, property } of controls) it(`${bug} (${property})`, () => {
    plant.bug = bug;
    const alpha = noteHalf(2, 5);
    const r = explore(alpha, () => () => false, { stopAtFirst: true });
    expect(r.failing.length, `${bug}: no interleaving failed`).toBeGreaterThan(0);
    console.info(`[stampedExhaustivePlanted] ${bug}: red after ${r.checked} settled runs — ${describeActs(alpha, r.failing[0]!.acts)}: ${r.failing[0]!.failures[0]}`);
  }, 600_000);
});

describe("§6.2 「送達」 negative controls: each turns the walk that delivers every unit of a change on its own and checks every step red", () => {
  // the alphabet of the walk in pieces (stampedExhaustive.test.ts PIECES_KINDS), at the smallest size each control needs
  const PIECES: NoteAct[] = ["note.derived", "note.title", "note.slug", "note.rename", "note.purge", "rescue.dismiss"];
  const controls: { bug: LifePlant; nodes: number; ops: number; property: string }[] = [
    // §6.6 fourth case: n1 holds the creation and a slug written after a rename; the rename's title, which n1 never held, is ended with it
    { bug: "10-seen-dots-not-fields", nodes: 2, ops: 4, property: "XS3, XS10: a delete ends only the (dot, field) its deleter held, not every field of a dot it held one field of" },
    // §6.6 fifth case, the view half: a node that has the set-aside but not yet the delete stops showing a write of a live generation (make, title, delete
    // without the title, set the rescued title aside; the maker gets the set-aside before the delete)
    { bug: "6.6-dismiss-on-a-live-generation", nodes: 2, ops: 4, property: "XS3 by step: with no delete on a node, nothing it was handed leaves its view" },
    // `parts` (parts.ts): a creation counted per field never adds up on the node that has its one `*` cell; a rename's title alone counted as the rename whole
    { bug: "parts-creation-per-field", nodes: 2, ops: 1, property: "S3: a node handed every element of a write holds it whole by its own count" },
    { bug: "whole-on-any-piece", nodes: 2, ops: 2, property: "S3: a node holds a write whole only once it was handed every element of it" },
  ];
  for (const { bug, nodes, ops, property } of controls) it(`${bug}, ${nodes} nodes × ${ops} changes (${property})`, () => {
    plant.bug = bug;
    const alpha = noteHalf(nodes, ops, PIECES, { pieces: true, everyStep: true });
    const r = explore(alpha, () => () => false, { stopAtFirst: true });
    expect(r.failing.length, `${bug}: no interleaving failed`).toBeGreaterThan(0);
    console.info(`[stampedExhaustivePlanted] ${bug}, in pieces: red after ${r.interleavings} interleavings — ${describeActs(alpha, r.failing[0]!.acts)}: ${r.failing[0]!.failures[0]}`);
  }, 600_000);
});

describe("§6.6 negative controls: each fixed case goes red with its planted rule", () => {
  it("first case, with a set-aside that records only the chosen cell: some grouping of the stores keeps b in the rescue list", () => {
    plant.bug = "6.6-dismiss-only-the-chosen";
    const { b, results } = rescueCaseOne();
    expect(results.size).toBeGreaterThan(1);
    void b;
  });
  it("second case, with a set-aside that names writes, not cells: the rename's slug leaves the list with its title", () => {
    plant.bug = "9-dismissed-by-dot";
    const { b, after } = rescueCaseTwo();
    expect(rescued(after)).not.toContain(`${b}@slug`);
  });
  it("fourth case, with a delete's `seen` a set of dots of every field together (control 10): the rename's title is ended with its slug, and nothing is rescued", () => {
    plant.bug = "10-seen-dots-not-fields";
    const { b, n0 } = rescueCaseFour();
    expect(rescued(n0)).not.toContain(`${b}@title`);
  });
  it("fifth case, the view half, with a set-aside that ends its cells while their generation is alive: the node without the delete stops showing y", () => {
    plant.bug = "6.6-dismiss-on-a-live-generation";
    const { y, before } = rescueCaseFive();
    expect(heads(before, "title")).not.toEqual([y]);
  });
});
