// Random undo of an AI run over a note's paragraphs (services/noteMerge/undo.ts, asked as updateNode asks it). The AI
// changes, adds, deletes and moves paragraphs, a person then does the same, and the run is taken back. Every word is
// written once, so a word seen twice is text held twice.
//
//   PROPS_SEED=123 PROPS_RUNS=200 npx vitest run src/test/properties/undoRunParagraphs.property.test.ts

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mergeSavedText } from "../../services/noteMerge/index.js";
import { check, PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";

type Op =
  | { kind: "append" | "prepend" | "delete"; at: number }
  | { kind: "add"; at: number }
  | { kind: "move"; at: number; to: number };
/** `copies`: paragraphs that start with the very same words as the first one. */
type Plan = { paragraphs: number; copies: number; ai: Op[]; person: Op[] };

const opArb = (kinds: readonly Op["kind"][]): fc.Arbitrary<Op> =>
  fc.record({ kind: fc.constantFrom(...kinds), at: fc.nat(9), to: fc.nat(9) }) as fc.Arbitrary<Op>;
const planArb = (kinds: readonly Op["kind"][]): fc.Arbitrary<Plan> => fc.record({
  paragraphs: fc.integer({ min: 1, max: 5 }),
  copies: fc.constantFrom(0, 0, 0, 1),
  ai: fc.array(opArb(kinds), { minLength: 1, maxLength: 5 }),
  person: fc.array(opArb(kinds), { minLength: 0, maxLength: 3 }),
});

type Paragraph = { id: number; words: string[]; personTouched: boolean; fromAi: boolean };

const textOf = (p: Paragraph) => p.words.join(" ");
const noteOf = (ps: readonly Paragraph[]) => ps.map(textOf).join("\n\n") + (ps.length ? "\n" : "");

function run(plan: Plan) {
  let n = 0, id = 0;
  const word = (who: string) => `${who}${String.fromCodePoint(0x4e00 + ++n * 7)}${String.fromCodePoint(0x6000 + n * 11)}`;
  const fresh = (who: string): Paragraph => ({ id: ++id, words: [word(who), word(who), word(who)], personTouched: who === "人", fromAi: who === "機" });
  const before = Array.from({ length: plan.paragraphs }, () => fresh("原"));
  for (let i = 0; i < plan.copies; i++) before.push({ ...fresh("原"), words: [...before[0]!.words] });
  const deletedByPerson = new Set<number>();
  const apply = (ps: Paragraph[], op: Op, who: "機" | "人") => {
    const out = ps.map((p) => ({ ...p, words: [...p.words] }));
    if (op.kind === "add") out.splice(op.at % (out.length + 1), 0, fresh(who));
    if (!out.length || op.kind === "add") return out;
    const at = op.at % out.length;
    const p = out[at]!;
    if (op.kind === "move") {
      out.splice(at, 1);
      out.splice(op.to % (out.length + 1), 0, p);
      return out;
    }
    if (who === "人") p.personTouched = true;
    if (op.kind === "delete") {
      out.splice(at, 1);
      if (who === "人") deletedByPerson.add(p.id);
    } else if (op.kind === "append") p.words.push(word(who));
    else p.words.unshift(word(who));
    return out;
  };
  const end = plan.ai.reduce((ps, op) => apply(ps, op, "機"), before);
  const now = plan.person.reduce((ps, op) => apply(ps, op, "人"), end);
  const merge = mergeSavedText(noteOf(end), noteOf(before), noteOf(now), { by: "run" });
  return { before, end, now, merge };
}

const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean);
const count = <T>(xs: Iterable<T>) => {
  const counts = new Map<T, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  return counts;
};

/** What must hold whatever was done: nothing twice, nothing the person typed lost. */
function checkSafe(plan: Plan) {
  const { before, end, now, merge } = run(plan);
  const note = () => JSON.stringify({ before: noteOf(before), ai: noteOf(end), person: noteOf(now), got: merge.merged });
  const [got, was, held] = [merge.merged, noteOf(before), noteOf(now)].map((t) => count(wordsIn(t)));
  for (const [w, k] of got!) expect(k, `${w} held twice ${note()}`).toBeLessThanOrEqual(Math.max(was!.get(w) ?? 0, held!.get(w) ?? 0));
  for (const w of held!.keys()) if (w.startsWith("人")) expect(got!.has(w), `${w} lost ${note()}`).toBe(true);
  return { before, end, now, merge, note };
}

/** And, with no paragraph moved: what the person left alone is as before the run, and what the run added is gone. */
function checkTakenBack(plan: Plan) {
  const { before, end, now, merge, note } = checkSafe(plan);
  const got = count(merge.merged.split(/\n\n+/).map((p) => p.trim()).filter(Boolean));
  const touched = new Set(now.filter((p) => p.personTouched).map((p) => p.id));
  const present = new Set(now.map((p) => p.id));
  // a paragraph the person edited or deleted is theirs; the run's own deletions come back
  // one the run took out, where the person then edited what the run had put in: the two read as one paragraph rewritten, a conflict
  const replaced = new Set(now.some((p) => p.fromAi && p.personTouched) ? before.filter((p) => !end.some((e) => e.id === p.id)).map((p) => p.id) : []);
  const untouched = before.filter((p) => !touched.has(p.id) && !replaced.has(p.id) && !(plan.person.some((o) => o.kind === "delete") && !present.has(p.id)));
  for (const [text, k] of count(untouched.map(textOf))) expect(got.get(text) ?? 0, `「${text}」 is not back ${note()}`).toBeGreaterThanOrEqual(k);
  const theirs = new Set(before.map(textOf));
  for (const p of now) if (!p.personTouched && !theirs.has(textOf(p))) expect(got.has(textOf(p)), `the run's 「${textOf(p)}」 is still there ${note()}`).toBe(false);
}

describe("undo of an AI run, random paragraphs", () => {
  it("never holds text twice or loses what the person typed, moves included", () => {
    check(fc.property(planArb(["append", "prepend", "delete", "add", "move"]), (plan) => { checkSafe(plan); }));
  });

  // Not asked of notes holding one paragraph twice: when the run also drops or rewrites one of the two, which one is gone cannot be told, and the
  // merge may then leave the note as it is (safe: the test above holds there too).
  it("with no paragraph moved and none held twice, takes back everything the person did not touch", () => {
    check(fc.property(planArb(["append", "prepend", "delete", "add"]).map((plan) => ({ ...plan, copies: 0 })), checkTakenBack));
  });
});

// Chinese as it is written, with no space between words, and a run that also cuts and joins paragraphs: text held twice or gone shows only mark by
// mark, every mark of a word here being written once.
type Cut = { kind: "append" | "prepend" | "delete" | "add" | "split" | "join"; at: number };
const cutArb = (kinds: readonly Cut["kind"][]): fc.Arbitrary<Cut> => fc.record({ kind: fc.constantFrom(...kinds), at: fc.nat(9) });
const cutPlanArb = fc.record({
  paragraphs: fc.integer({ min: 1, max: 4 }),
  ai: fc.array(cutArb(["append", "prepend", "delete", "add", "split", "join"]), { minLength: 1, maxLength: 4 }),
  person: fc.array(cutArb(["append", "prepend", "delete", "add"]), { minLength: 1, maxLength: 3 }),
});

describe("undo of an AI run, random Chinese with paragraphs cut and joined", () => {
  it("never holds a mark twice, or loses one every version holds or the person typed", () => {
    check(fc.property(cutPlanArb, (plan) => {
      let n = 0;
      const word = (who: string) => `${who}${String.fromCodePoint(0x4e00 + ++n * 7)}${String.fromCodePoint(0x6000 + n * 11)}`;
      const fresh = (who: string) => [word(who), word(who), word(who)];
      const apply = (ps: string[][], { kind, at }: Cut, who: string) => {
        const out = ps.map((p) => [...p]);
        if (kind === "add") { out.splice(at % (out.length + 1), 0, fresh(who)); return out; }
        if (!out.length) return out;
        const i = at % out.length, p = out[i]!;
        if (kind === "delete") out.splice(i, 1);
        else if (kind === "append") p.push(word(who));
        else if (kind === "prepend") p.unshift(word(who));
        else if (kind === "split") { if (p.length > 1) out.splice(i, 1, p.slice(0, 1 + (at % (p.length - 1))), p.slice(1 + (at % (p.length - 1)))); }
        else if (i + 1 < out.length) out.splice(i, 2, [...p, ...out[i + 1]!]);
        return out;
      };
      const before = Array.from({ length: plan.paragraphs }, () => fresh("原"));
      const end = plan.ai.reduce((ps, op) => apply(ps, op, "機"), before);
      const now = plan.person.reduce((ps, op) => apply(ps, op, "人"), end);
      const texts = [before, end, now].map((ps) => ps.map((p) => p.join("")).join("\n\n") + (ps.length ? "\n" : ""));
      const [was, run, held] = texts as [string, string, string];
      const got = mergeSavedText(run, was, held, { by: "run" }).merged;
      const note = JSON.stringify({ before: was, ai: run, person: held, got });
      const marksIn = (text: string) => count(text.replace(/\s/g, ""));
      const [inGot, inWas, inRun, inHeld] = [got, was, run, held].map(marksIn) as [Map<string, number>, Map<string, number>, Map<string, number>, Map<string, number>];
      // 原, 機 and 人 stand in many words
      const once = [...new Set([...inGot.keys(), ...inHeld.keys()])].filter((m) => !"原機人".includes(m));
      for (const m of once) {
        expect(inGot.get(m) ?? 0, `${m} held twice ${note}`).toBeLessThanOrEqual(Math.max(inWas.get(m) ?? 0, inHeld.get(m) ?? 0));
        const everywhere = inWas.has(m) && inRun.has(m) && inHeld.has(m);
        const typed = inHeld.has(m) && !inRun.has(m);
        if (everywhere || typed) expect(inGot.has(m), `${m} lost ${note}`).toBe(true);
      }
    }));
  });
});

// Undo and then redo, as History runs them (services/history/agentRunUndo.ts), against how they ran before the paragraph merge (the line merge of a
// person's save keeping what the note holds, the redo over the whole run): the paragraphs show no more cases with a mark held twice, a mark lost, or
// a mark the person deleted back again, and none of their own. The person may also write (and delete) before the undo and between the undo and the
// redo; paragraphs hold their words with no space, a comma or a line between them.
type Step = { kind: "append" | "prepend" | "delete" | "add" | "split" | "join"; at: number };
const stepArb = fc.record({ kind: fc.constantFrom<Step["kind"]>("append", "prepend", "delete", "add", "split", "join"), at: fc.nat(9) });
const redoPlanArb = fc.record({
  paragraphs: fc.integer({ min: 1, max: 4 }),
  joint: fc.constantFrom("", "，", "\n"),
  ai: fc.array(stepArb, { minLength: 1, maxLength: 4 }),
  person: fc.array(stepArb, { minLength: 0, maxLength: 3 }),
  between: fc.array(stepArb, { minLength: 0, maxLength: 2 }),
});
type RedoPlan = { paragraphs: number; joint: string; ai: Step[]; person: Step[]; between: Step[] };

/** Every word written once, of marks written once: a mark held twice is text held twice. */
function wordsAt() {
  let n = 0;
  return (who: string) => `${who}${String.fromCodePoint(0x4e00 + ++n * 7)}${String.fromCodePoint(0x6000 + n * 11)}`;
}
function stepper(word: (who: string) => string) {
  return (ps: string[][], { kind, at }: Step, who: string) => {
    const out = ps.map((p) => [...p]);
    if (kind === "add") { out.splice(at % (out.length + 1), 0, [word(who), word(who)]); return out; }
    if (!out.length) return out;
    const i = at % out.length, p = out[i]!;
    if (kind === "delete") out.splice(i, 1);
    else if (kind === "append") p.push(word(who));
    else if (kind === "prepend") p.unshift(word(who));
    else if (kind === "split") { if (p.length > 1) out.splice(i, 1, p.slice(0, 1 + (at % (p.length - 1))), p.slice(1 + (at % (p.length - 1)))); }
    else if (i + 1 < out.length) out.splice(i, 2, [...p, ...out[i + 1]!]);
    return out;
  };
}

type Flow = "paragraphs" | "lines";
/** The note after the undo and the redo (or after the person's writing alone where there was no undo to redo), for one way of merging. */
function undoThenRedo(plan: RedoPlan, flow: Flow): { final: string; held: string; texts: string[]; deleted: string[] } {
  const word = wordsAt();
  const step = stepper(word);
  const textOf = (ps: string[][]) => ps.map((p) => p.join(plan.joint)).join("\n\n") + (ps.length ? "\n" : "");
  const parse = (text: string) => text.split(/\n\n+/).map((p) => p.trim()).filter(Boolean).map((p) => (plan.joint ? p.split(plan.joint) : p.match(/.{3}/gu) ?? [p]));
  const before = Array.from({ length: plan.paragraphs }, () => [word("原"), word("原"), word("原")]);
  const end = plan.ai.reduce((ps, s) => step(ps, s, "機"), before);
  const now = plan.person.reduce((ps, s) => step(ps, s, "人"), end);
  const merge = (base: string, sent: string, held: string) =>
    mergeSavedText(base, sent, held, flow === "paragraphs" ? { by: "run" } : { by: "person", keep: "current" });
  const [was, ran, held] = [before, end, now].map(textOf) as [string, string, string];
  const undo = merge(ran, was, held);
  // an undo is recorded when it saves: merging by lines also when it conflicts and changes nothing (then a redo goes over the whole run); merging by
  // paragraphs never then, so there is no redo
  const recorded = undo.merged !== held || (flow === "lines" && undo.conflicts.length > 0);
  // the person writes on what they see; a word is a run of three marks when nothing stands between words
  const later = textOf(plan.between.reduce((ps, s) => step(ps, s, "人"), parse(undo.merged)));
  const texts = [was, ran, held, later];
  // what the person deleted, before the undo or between it and the redo
  const deleted = [[ran, held], [undo.merged, later]].map(([from, to]) => [from!, to!].map(marksIn) as [Map<string, number>, Map<string, number>])
    .flatMap(([from, to]) => [...from.keys()].filter((m) => !to.has(m)));
  if (!recorded) return { final: later, held: later, texts, deleted };
  // a redo that changes nothing saves nothing either way
  const redo = flow === "paragraphs" ? merge(undo.merged, held, later) : merge(was, ran, later);
  return { final: redo.merged, held: later, texts, deleted };
}

const marksIn = (text: string) => count([...text.replace(/[\s，]/g, "")].filter((m) => !"原機人".includes(m)));

/** Whether the note ends with a mark held twice, whether it lost one every version held or one the person typed, and whether one the person deleted
 *  is back. */
function harm({ final, held, texts, deleted }: ReturnType<typeof undoThenRedo>): { twice: boolean; lost: boolean; back: boolean } {
  const got = marksIn(final);
  const twice = [...got.values()].some((k) => k > 1);
  const inHeld = marksIn(held), each = texts.map(marksIn);
  const typed = [...inHeld.keys()].filter((m) => !each[0]!.has(m) && !each[1]!.has(m));
  const everywhere = [...inHeld.keys()].filter((m) => each.every((x) => x.has(m)));
  const lost = [...typed, ...everywhere].some((m) => !got.has(m));
  return { twice, lost, back: deleted.some((m) => got.has(m)) };
}

describe("undo then redo of an AI run, random Chinese", () => {
  // counted over many notes, not asked note by note: the line merge holds text twice or loses it in some, and the paragraphs must do no worse in
  // any of them
  it("has no more cases with a mark held twice, lost, or deleted and back than the line merge had, and none the line merge had not", () => {
    const plans = fc.sample(redoPlanArb, { seed: PROPS_SEED, numRuns: Math.max(PROPS_RUNS, 400) });
    const none = () => ({ twice: 0, lost: 0, back: 0 });
    const tally = { paragraphs: none(), lines: none(), onlyParagraphs: none() };
    for (const plan of plans) {
      const [ours, before] = (["paragraphs", "lines"] as const).map((flow) => harm(undoThenRedo(plan, flow))) as [ReturnType<typeof harm>, ReturnType<typeof harm>];
      for (const k of ["twice", "lost", "back"] as const) {
        tally.paragraphs[k] += Number(ours[k]);
        tally.lines[k] += Number(before[k]);
        tally.onlyParagraphs[k] += Number(ours[k] && !before[k]);
      }
    }
    const told = JSON.stringify(tally);
    expect(tally.paragraphs.twice, told).toBeLessThanOrEqual(tally.lines.twice);
    expect(tally.paragraphs.lost, told).toBeLessThanOrEqual(tally.lines.lost);
    expect(tally.paragraphs.back, told).toBeLessThanOrEqual(tally.lines.back);
    expect(tally.onlyParagraphs, told).toEqual(none());
  }, 120_000);
});
