// Two writers editing one note body, for the body merge's provenance properties
// (properties/bodyMergeProvenance.property.test.ts) and the conflict-rate measurement
// (docs/research/eg-walker-bench/bench/src/paraId/runRules.ts).
//
// A body is paragraphs of lines; every base line is unique (it carries its index), and
// every piece of text a writer adds carries that writer's tag and a counter ("甲3",
// "乙1"), so "this text was written by that writer" is exact. Lines end in "。" or a
// list marker starts them, as real notes do: the shared "。" is what let rules 1–2
// splice one writer's addition into the other writer's new paragraph.

import fc from "fast-check";

export type Paragraphs = string[][];
export type WriterEdit =
  | { op: "type"; p: number; l: number; at: number; text: string } // add characters inside a line
  | { op: "addPara"; at: number; lines: number } // a new paragraph
  | { op: "addLine"; p: number; at: number } // a new line inside a paragraph
  | { op: "deleteLine"; p: number; l: number }
  | { op: "deletePara"; p: number }
  | { op: "rewriteLine"; p: number; l: number } // replace a line's text
  | { op: "movePara"; p: number; to: number }
  | { op: "splitLine"; p: number; l: number; at: number };

const SENTENCES = ["今天開會討論進度。", "下週要交報告。", "記得買牛奶。", "這段要再想想。", "- 寄包裹", "- 繳電費", "Read the paper.", "TODO: follow up"];
const TYPED = ["很", "（補充）", "，然後", "。", "!", " ok"];

export const renderParagraphs = (doc: Paragraphs): string => doc.map((p) => p.join("\n")).join("\n\n") + "\n";

export const baseDoc: fc.Arbitrary<Paragraphs> = fc
  .array(fc.array(fc.nat(SENTENCES.length - 1), { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 5 })
  .map((paras) => {
    let n = 0;
    return paras.map((p) => p.map((k) => { const s = SENTENCES[k]!; n++; return s.endsWith("。") ? `${s.slice(0, -1)}${n}。` : `${s} ${n}`; }));
  });

const writerEdit: fc.Arbitrary<WriterEdit> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ op: fc.constant("type" as const), p: fc.nat(99), l: fc.nat(99), at: fc.nat(99), text: fc.constantFrom(...TYPED) }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant("addPara" as const), at: fc.nat(99), lines: fc.integer({ min: 1, max: 2 }) }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant("addLine" as const), p: fc.nat(99), at: fc.nat(99) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("deleteLine" as const), p: fc.nat(99), l: fc.nat(99) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("deletePara" as const), p: fc.nat(99) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("rewriteLine" as const), p: fc.nat(99), l: fc.nat(99) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("movePara" as const), p: fc.nat(99), to: fc.nat(99) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant("splitLine" as const), p: fc.nat(99), l: fc.nat(99), at: fc.nat(99) }) },
);
export const writerEdits = fc.array(writerEdit, { minLength: 1, maxLength: 3 });

/** One writer's text: `edits` applied to `doc`, every added piece tagged with `tag` and a counter. */
export function write(doc: Paragraphs, edits: WriterEdit[], tag: string): Paragraphs {
  const out = doc.map((p) => [...p]);
  let n = 0;
  const fresh = (end: string) => `${tag}${n++}${end}`;
  for (const e of edits) {
    if (e.op === "addPara") {
      out.splice(e.at % (out.length + 1), 0, Array.from({ length: e.lines }, () => fresh("寫的新段落。")));
      continue;
    }
    if (out.length === 0) continue;
    const p = e.p % out.length;
    const para = out[p]!;
    const l = "l" in e ? e.l % para.length : 0;
    if (e.op === "type") {
      const line = para[l]!;
      const at = e.at % (line.length + 1);
      para[l] = line.slice(0, at) + `${tag}${n++}${e.text}` + line.slice(at);
    } else if (e.op === "addLine") para.splice(e.at % (para.length + 1), 0, fresh("加的一行。"));
    else if (e.op === "rewriteLine") para[l] = fresh("改寫的一行。");
    else if (e.op === "deleteLine") { para.splice(l, 1); if (para.length === 0) out.splice(p, 1); }
    else if (e.op === "deletePara") out.splice(p, 1);
    else if (e.op === "movePara") { const [moved] = out.splice(p, 1); out.splice(e.to % (out.length + 1), 0, moved!); }
    else { // splitLine: a line break typed inside a line
      const line = para[l]!;
      const at = 1 + (e.at % Math.max(1, line.length - 1));
      if (at < line.length) para.splice(l, 1, line.slice(0, at), line.slice(at));
    }
  }
  return out;
}

/** The tagged pieces a text holds ("甲3"). */
export const tagsIn = (text: string, tag: string): string[] => text.match(new RegExp(`${tag}\\d+`, "g")) ?? [];

const nonBlank = (text: string) => text.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.trim() !== "");

const NEW_LINE = "(?:寫的新段落|加的一行|改寫的一行)";

/** Whether `m` is one piece of `x` and one piece of `y` merged: a run of consecutive characters of `x` and a run of `y`
 *  (either may be empty) are both in `m` in order, and every character of `m` belongs to one of them or to both (a
 *  character both writers kept, base text, is there once). Nothing else: a character neither run holds is invented.
 *  The pieces can be anywhere in their lines: a writer who split a line twice leaves its middle on a line of its own,
 *  and the other writer's line holds that middle with the other writer's addition in it. */
export function mergedFromPieces(m: string, x: string, y: string): boolean {
  // State (i, j): the piece of x continues at x[i] (i = -1: not started yet), likewise y at y[j]. A piece ends by
  // never being matched again. Each character of m advances x's piece, y's piece, or both.
  const W = y.length + 2;
  const at = (i: number, j: number) => (i + 1) * W + (j + 1);
  let now = new Uint8Array((x.length + 2) * W);
  now[at(-1, -1)] = 1;
  for (const ch of m) {
    const next = new Uint8Array(now.length);
    const xs = (i: number) => (i < 0 ? [...x].flatMap((c, s) => (c === ch ? [s + 1] : [])) : x[i] === ch ? [i + 1] : []);
    const ys = (j: number) => (j < 0 ? [...y].flatMap((c, s) => (c === ch ? [s + 1] : [])) : y[j] === ch ? [j + 1] : []);
    let any = false;
    for (let i = -1; i <= x.length; i++) for (let j = -1; j <= y.length; j++) {
      if (!now[at(i, j)]) continue;
      const nx = xs(i), ny = ys(j);
      for (const i2 of nx) { next[at(i2, j)] = 1; any = true; }
      for (const j2 of ny) { next[at(i, j2)] = 1; any = true; }
      for (const i2 of nx) for (const j2 of ny) next[at(i2, j2)] = 1;
    }
    if (!any) return false;
    now = next;
  }
  return true;
}

/** Merged lines nobody wrote. A line of base or of a writer is fine, and so is one base line with both writers'
 *  additions to it (rule F03, decisions-core-sync.md: both only added characters, both kept), also when one writer split
 *  that line (Enter typed inside it, once or more) and the merge holds a piece of it. Not fine:
 *  - spliced: one writer's text inside a line the other writer newly wrote (rules 1–2: "新增（我）。");
 *  - invented: not a piece of any of the three texts, and not one piece of a line of each writer merged with nothing
 *    added (mergedFromPieces). */
export function unwrittenLines(base: string, a: string, b: string, merged: string): string[] {
  const B = nonBlank(base), A = nonBlank(a), C = nonBlank(b);
  const known = new Set([...B, ...A, ...C]);
  const docs = [base, a, b].map((t) => t.replace(/\s+/g, ""));
  const spliced = (m: string) => [["甲", "乙"], ["乙", "甲"]].some(([w, o]) => new RegExp(`${o}\\d+${NEW_LINE}`).test(m) && new RegExp(`${w}\\d+`).test(m));
  const letters = (s: string) => new Set(s);
  return nonBlank(merged).filter((m) => {
    if (known.has(m)) return false;
    if (spliced(m)) return true;
    if (docs.some((d) => d.includes(m.replace(/\s+/g, "")))) return false;
    const need = letters(m);
    // Only pairs of lines that together hold every character of m can cover it (cheap filter before the search).
    return !A.some((x) => C.some((y) => [...need].every((c) => x.includes(c) || y.includes(c)) && mergedFromPieces(m, x, y)));
  });
}

/** Non-blank lines the merged body holds more often than base plus what each writer added of them. Base lines are
 *  unique and writers add tagged lines; only splitting a line can give two writers the same new line. */
export function doubledLines(base: string, a: string, b: string, merged: string): string[] {
  const count = (text: string) => { const m = new Map<string, number>(); for (const l of nonBlank(text)) m.set(l, (m.get(l) ?? 0) + 1); return m; };
  const cb = count(base), ca = count(a), cc = count(b);
  return [...count(merged)].filter(([l, n]) => (cb.has(l) || ca.has(l) || cc.has(l)) && n > (cb.get(l) ?? 0) + Math.max(0, (ca.get(l) ?? 0) - (cb.get(l) ?? 0)) + Math.max(0, (cc.get(l) ?? 0) - (cb.get(l) ?? 0))).map(([l]) => l);
}
