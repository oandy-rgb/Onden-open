// Two sides that want different things for one paragraph's place (services/noteMerge/moveClash.ts): whoever dragged it last keeps their place, a drag beats
// a join, and what was not done is said (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.4).
import { describe, expect, it } from "vitest";
import { mergeParagraphs } from "../services/noteMerge/paragraphs.js";
import { movedParagraphs, type Drag } from "../services/blockMoves/index.js";
import { splitUnits } from "../services/eventLog/index.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { seedFrom } from "./helpers/propsConfig.js";

const [甲, 乙, 丙, 丁, 新] = ["甲段講天氣很好。", "乙段說午餐吃麵。", "丙段記下週要考試。", "丁段寫回家作業。", "新段是另外一件事。"];
const P = (...p: string[]) => p.join("\n\n");

/** A side that dragged `blocks` of `base`, at `wall` by its write's clock. */
type Side = { text: string; wall: number; blocks: string[]; movedAt?: number };
const written = (base: string, origin: string, { text, wall, blocks, movedAt }: Side) => ({
  writer: { origin, seq: 1 }, text,
  moves: blocks.map((b): Drag => ({ from: base.indexOf(b), len: b.length, at: text.indexOf(b), kind: b.startsWith("#") ? "section" : "block",
    ...(movedAt === undefined ? {} : { movedAt }), by: { wall, counter: 0, origin, seq: 1 } })),
});
/** Both orders of the sides, which must agree. */
function merged(base: string, x: Side, y: Side) {
  const sides = [written(base, "x", x), written(base, "y", y)];
  const one = mergeParagraphs(base, sides), two = mergeParagraphs(base, [...sides].reverse());
  if (one?.clean) expect(two).toEqual(one);
  return one && { text: one.merged, clean: one.clean, notes: (one.moveNotes ?? []).map(({ kind, preview }) => ({ kind, preview })) };
}
const twice = (preview: string) => ({ kind: "moved_twice", preview });

describe("two sides dragged one paragraph", () => {
  const base = P(甲, 乙, 丙);
  const toEnd = { text: P(乙, 丙, 甲), blocks: [甲] }, between = { text: P(乙, 甲, 丙), blocks: [甲] };

  it("whoever dragged it last keeps their place, whichever is sent first", () => {
    expect(merged(base, { ...toEnd, wall: 1 }, { ...between, wall: 2 })).toEqual({ text: P(乙, 甲, 丙), clean: true, notes: [twice(甲)] });
    expect(merged(base, { ...toEnd, wall: 2 }, { ...between, wall: 1 })).toEqual({ text: P(乙, 丙, 甲), clean: true, notes: [twice(甲)] });
  });

  it("last by when it was dragged: a save that waited offline is stamped when it is received", () => {
    expect(merged(base, { ...toEnd, wall: 9, movedAt: 1 }, { ...between, wall: 2 })?.text).toBe(P(乙, 甲, 丙));
    expect(merged(base, { ...toEnd, wall: 9, movedAt: 3 }, { ...between, wall: 2 })?.text).toBe(P(乙, 丙, 甲));
    // the same moment: the order of the two writes
    expect(merged(base, { ...toEnd, wall: 5 }, { ...between, wall: 5 })?.text).toBe(P(乙, 甲, 丙));
  });

  it("what else each of them wrote is kept", () => {
    const both = merged(base, { text: P(乙, `${丙}改`, 甲), blocks: [甲], wall: 1 }, { text: P(`${乙}改`, 甲, 丙, 新), blocks: [甲], wall: 2 });
    expect(both).toEqual({ text: P(`${乙}改`, 甲, `${丙}改`, 新), clean: true, notes: [twice(甲)] });
  });

  it("both dragged it to one place: nobody is told anything", () => {
    expect(merged(base, { text: P(乙, 丙, 甲, 新), blocks: [甲], wall: 1 }, { ...toEnd, wall: 2 })).toEqual({ text: P(乙, 丙, 甲, 新), clean: true, notes: [] });
  });

  it("one of them has no record of it: nobody can say who was last, so it is asked", () => {
    expect(merged(base, { ...toEnd, wall: 1 }, { ...between, wall: 2, blocks: [] })?.clean ?? false).toBe(false);
  });

  it("two of them dragged to one place in another order: the later order, and both are told of", () => {
    const four = P(甲, 乙, 丙, 丁);
    expect(merged(four, { text: P(丙, 丁, 甲, 乙), blocks: [甲, 乙], wall: 1 }, { text: P(丙, 丁, 乙, 甲), blocks: [甲, 乙], wall: 2 }))
      .toEqual({ text: P(丙, 丁, 乙, 甲), clean: true, notes: [twice(甲), twice(乙)] });
  });
});

describe("a section and a paragraph of it, each dragged by another side", () => {
  const two = P("# 二", 乙, 丙), three = P("# 三", 丁), base = P(甲, two, three);
  const section = { text: P(甲, three, two), blocks: [two] }, one = { text: P(丙, 甲, "# 二", 乙, three), blocks: [丙] };

  it("the paragraph goes with whoever dragged last, the rest of the section with its drag", () => {
    expect(merged(base, { ...section, wall: 1 }, { ...one, wall: 2 })).toEqual({ text: P(丙, 甲, three, "# 二", 乙), clean: true, notes: [twice(丙)] });
    expect(merged(base, { ...section, wall: 2 }, { ...one, wall: 1 })).toEqual({ text: P(甲, three, two), clean: true, notes: [twice(丙)] });
  });

  it("both dragged the section: one note, by its heading", () => {
    expect(merged(base, { ...section, wall: 1 }, { text: P(two, 甲, three), blocks: [two], wall: 2 }))
      .toEqual({ text: P(two, 甲, three), clean: true, notes: [twice("# 二")] });
  });
});

describe("one side joined two paragraphs, the other dragged one of them away", () => {
  const base = P(甲, 乙, 丙, 丁), away = { text: P(甲, 丙, 丁, 乙), blocks: [乙], wall: 1 };

  it.each([["line end", "\n"], ["space", " "], ["nothing", ""]])("the drag stands and the join is said to be lost (%s between them)", (_name, glue) => {
    const join = 甲 + glue + 乙;
    expect(merged(base, away, { text: P(join, 丙, 丁), blocks: [], wall: 2 }))
      .toEqual({ text: P(甲, 丙, 丁, 乙), clean: true, notes: [{ kind: "join_lost", preview: 甲 }] });
  });

  it.each(["\n", " ", ""])("what the joiner dragged is still known once the join is undone (%j between them)", (glue) => {
    // x joins 甲 and 乙 and drags 丙 behind 丁; y drags 乙 to the end and 丙 to the front
    const x = { text: P(甲 + glue + 乙, 丁, 丙), blocks: [丙] }, y = { text: P(丙, 甲, 丁, 乙), blocks: [乙, 丙] };
    const notes = [{ kind: "join_lost", preview: 甲 }, twice(丙)];
    expect(merged(base, { ...x, wall: 1 }, { ...y, wall: 2 })).toEqual({ text: P(丙, 甲, 丁, 乙), clean: true, notes });
    expect(merged(base, { ...x, wall: 2 }, { ...y, wall: 1 })).toEqual({ text: P(甲, 丁, 丙, 乙), clean: true, notes });
  });

  it("what the joiner wrote elsewhere is kept", () => {
    expect(merged(base, away, { text: P(`${甲}\n${乙}`, `${丙}改`, 丁, 新), blocks: [], wall: 2 })?.text).toBe(P(甲, `${丙}改`, 丁, 新, 乙));
  });

  it("typed in as well: asked", () => {
    expect(merged(base, away, { text: P(`${甲}\n${乙}改`, 丙, 丁), blocks: [], wall: 2 })?.clean ?? false).toBe(false);
  });
});

describe("random drags on both sides", () => {
  // paragraphs that share no word, so that each can be followed by its text
  const para = (n: number) => `${String.fromCharCode(...Array.from({ length: 12 }, (_, k) => 0x4e00 + 12 * n + k))}。`;
  type Rng = ReturnType<typeof makeRng>;

  /** One to three drags one after another, then an edit and a new paragraph by chance. Only the last drag of a paragraph is recorded. */
  function drags(rng: Rng, base: string[], fresh: () => string): { text: string[]; dragged: Set<string>; edits: Map<string, string>; added: string[] } {
    let text = [...base];
    const dragged = new Set<string>(), edits = new Map<string, string>(), added: string[] = [];
    for (let k = 1 + rng.int(3); k > 0; k--) {
      const [one] = text.splice(rng.int(text.length), 1);
      text.splice(rng.int(text.length + 1), 0, one!);
      dragged.add(one!);
    }
    const still = text.filter((p) => !dragged.has(p));
    if (still.length && rng.chance(0.4)) {
      const p = rng.pick(still);
      edits.set(p, `${p.slice(0, -1)}${fresh().slice(0, 4)}。`);
      text = text.map((q) => edits.get(q) ?? q);
    }
    if (rng.chance(0.4)) {
      added.push(fresh());
      text.splice(rng.int(text.length + 1), 0, added[0]!);
    }
    return { text, dragged, edits, added };
  }

  it("every paragraph once, what each wrote kept, one dragged by both where the later put it or asked, and said when it is not where one had it", () => {
    const seed = seedFrom("MOVE_CLASH_SEED"), RUNS = 1500;
    let both = 0;
    for (let run = 0; run < RUNS; run++) {
      const rng = makeRng(seed + run);
      let next = 0;
      const fresh = () => para(next++);
      const base = Array.from({ length: 3 + rng.int(6) }, fresh), text = P(...base);
      const [a, b] = [drags(rng, base, fresh), drags(rng, base, fresh)];
      if ([a, b].some((s) => P(...s.text) === text)) continue; // all put back: that side says nothing
      // the records are read when some side's paragraphs changed order (noteMerge/index.ts withMoves)
      if (![a, b].some((s) => movedParagraphs(splitUnits(text).units, splitUnits(P(...s.text)).units).length)) continue;
      const side = (s: typeof a, wall: number): Side => ({ text: P(...s.text), wall, blocks: [...s.dragged] });
      const got = merged(text, side(a, 1), side(b, 2)), where = `MOVE_CLASH_SEED=${seed} run ${run}\n${text}\n--- earlier\n${P(...a.text)}\n--- later\n${P(...b.text)}\n--- got\n${got?.text}`;
      const shared = [...a.dragged].filter((p) => b.dragged.has(p));
      both += Number(shared.length > 0);
      if (!got?.clean) {
        // asked only where both edited one paragraph
        expect([...a.edits.keys()].some((p) => b.edits.has(p)), where).toBe(true);
        continue;
      }
      const shown = got.text.split("\n\n"), now = (p: string) => (a.edits.has(p) && b.edits.has(p) ? null : a.edits.get(p) ?? b.edits.get(p) ?? p);
      expect([...shown].sort(), where).toEqual([...base.map(now), ...a.added, ...b.added].sort());
      // told of nothing that was not dragged twice, and never of the later one's own place
      for (const n of got.notes) expect(shared, where).toContain(n.preview);
      // one that only the later or both dragged stands between the paragraphs it was put between, seen from those nobody dragged
      const loose = new Set([...a.dragged, ...b.dragged]), firm = base.filter((p) => !loose.has(p));
      const before = (its: ReadonlyArray<string | null>, p: string) => firm.filter((f) => its.includes(now(f)) && its.indexOf(now(f)) < its.indexOf(p)).length;
      const named = (s: typeof a) => s.text.map((p) => now([...s.edits].find(([, v]) => v === p)?.[0] ?? p));
      for (const p of b.dragged) expect(before(shown, p), `${where}\n${p}`).toBe(before(named(b), p));
      for (const p of a.dragged) if (!b.dragged.has(p) || !got.notes.some((n) => n.preview === p)) expect(before(shown, p), `${where}\n${p}`).toBe(before(named(a), p));
    }
    expect(both).toBeGreaterThan(RUNS / 5);
  });
});
