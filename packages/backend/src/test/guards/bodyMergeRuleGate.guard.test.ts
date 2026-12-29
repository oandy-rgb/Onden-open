// The body merge rule is part of what two exchanging nodes must share: a shown body is each node's own merge of a note's heads
// (spine/stampedMerge/body.ts, services/shownBody.ts), so two nodes on different rules show different text from the same writes, and
// nothing refuses it. Nodes exchange only on an equal data shape, so the rule is tied to a shape (spine/syncDataShape.ts
// BODY_MERGE_RULE_SINCE_SHAPE) and these tests hold the two links of that chain:
//   1. a change of what mergeBody returns is a new rule: its output on a fixed corpus is pinned per rule (a rule kept for
//      redoing old merges must keep giving the same output too);
//   2. a new rule is a new data shape: it is in the table, at a shape above every earlier rule's, that the shape version has
//      reached, and whose own numbered line in syncDataShape.ts names it. The other way does not hold: a shape changes without the rule.
// docs/architecture/proposals/eg-walker-step1-2026-12-13.md §1.3, §4 batch 0.
import { fixedCase } from "../helpers/propsConfig.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CURRENT_BODY_MERGE_RULE, type BodyMergeRule } from "../../services/eventLog/bodyMerge.js";
import { mergeBody } from "../../services/eventLog/bodyMergeMoves.js";
import { SYNC_DATA_SHAPE_VERSION, mergeRulesOfShapes } from "../../spine/syncDataShape.js";
import { baseDoc, renderParagraphs, write, writerEdits } from "../helpers/bodyMergeWriters.js";

type Triple = { base: string; incoming: string; current: string };

/** Cases earlier rules got wrong, from the rule tests (bodyMergeMoves.test.ts, bodyMergeStrandedBase.test.ts). */
const KNOWN: Triple[] = [
  { base: "段落。\n", incoming: "段落。（補充）\n", current: "段落。很\n\n新增。\n" },
  { base: "第一行【B3】\n【A0字詞0】\n第二行\n", incoming: "第一行【B3】【B4】\n【A0字詞0】\n第二行\n", current: "第一行【A5】【B3】\n【A10字詞10】\n【A0字詞0】【A8字詞8】\n第二行\n" },
  { base: "上\n【A0字詞0】\n下\n", incoming: "上\n【A0字詞0】我\n下\n", current: "上\n【A10字詞10】\n【A0字詞0】【A8字詞8】\n下\n" },
  // the same with the edited line first: rule 4's one-insertion reading settles it from the start, not from the end (bodyMerge.ts oneInsertionReading)
  { base: "上\n【A0字詞0】\n下\n", incoming: "上\n【A0字詞0】我\n下\n", current: "上\n【A0字詞0】【A8字詞8】\n【A10字詞10】\n下\n" },
  { base: "top line\n\nbottom line stranded", incoming: "top line edited\n\nbottom line stranded", current: "top line\n\nbottom line" },
  { base: "甲\n乙\n丙\n", incoming: "乙\n甲\n丙\n", current: "甲\n乙\n丙\n丁\n" },
];

/** Two writers from one base, drawn with a fixed seed (helpers/bodyMergeWriters.ts: the writers of the provenance properties). */
const DRAWN: Triple[] = fc.sample(
  fc.tuple(baseDoc, writerEdits, writerEdits).map(([doc, a, b]) => ({
    base: renderParagraphs(doc), incoming: renderParagraphs(write(doc, a, "甲")), current: renderParagraphs(write(doc, b, "乙")),
  })),
  { seed: fixedCase(20261213, "merge rule gate reference corpus"), numRuns: 400 },
);

const CORPUS: Triple[] = [...KNOWN, ...DRAWN];
/** The rule a node of `shape` merges by, as the refusal of another data shape names it (mergeRulesOfShapes); null when the table has none for it. */
const ruleAt = (shape: number): number | null => {
  const named = /^body merge rule (\S+) there/.exec(mergeRulesOfShapes(shape))?.[1];
  return named === undefined || named === "unknown" ? null : Number(named);
};
const SHAPE_TEXT = readFileSync(join(import.meta.dirname, "../../spine/syncDataShape.ts"), "utf8");
/** The table (BODY_MERGE_RULE_SINCE_SHAPE) as written, sorted by rule. Read from the text, not through ruleAt: the refusal names no rule for a
 *  shape above the node's own, so an entry the version has not reached would not show there. */
const TABLE: (readonly [rule: number, shape: number])[] = [...(/BODY_MERGE_RULE_SINCE_SHAPE[^=]*=\s*\{([^}]*)\}/.exec(SHAPE_TEXT)?.[1] ?? "").matchAll(/(\d+)\s*:\s*(\d+)/g)]
  .map((m) => [Number(m[1]), Number(m[2])] as const)
  .sort((x, y) => x[0] - y[0]);
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The corpus itself: when only this moves, the generator (fast-check, bodyMergeWriters.ts) changed, not the merge. Pin the new
 *  corpus only after checking out the commit before that change and seeing every rule's output hash unchanged there. */
const CORPUS_SHA = "9494c0b2829dc37faca05e1c68b15337642c1f21a9136f0d6e1d59e2c5b7eefb";
/** mergeBody's whole output (merged text, clean, conflicts) over CORPUS, per rule. Change a rule's hash only by adding a rule. */
const OUTPUT_SHA: Readonly<Record<BodyMergeRule, string>> = {
  1: "0bc6e7ddc84c361c9ff99e0882766ddd857bb90b035584af55f100629c95ba41",
  2: "b9ea774f34cd85c5a46698adbb6cb216617c732b6a69d3420a64d7247da85fe1",
  3: "8f8964f5febd200e68bc6484c924091ce787f09410886e925950c8963f113841",
  4: "7a501c68c1cbc90da7eb6276b48ce992a383c1a689098f0bb96078a75dbcbd6e",
  // 5 to 11 change the merge by paragraphs (services/noteMerge); the line merge under them is rule 4's
  5: "7a501c68c1cbc90da7eb6276b48ce992a383c1a689098f0bb96078a75dbcbd6e",
  6: "7a501c68c1cbc90da7eb6276b48ce992a383c1a689098f0bb96078a75dbcbd6e",
  7: "7a501c68c1cbc90da7eb6276b48ce992a383c1a689098f0bb96078a75dbcbd6e",
  8: "7a501c68c1cbc90da7eb6276b48ce992a383c1a689098f0bb96078a75dbcbd6e",
  9: "7a501c68c1cbc90da7eb6276b48ce992a383c1a689098f0bb96078a75dbcbd6e",
  10: "7a501c68c1cbc90da7eb6276b48ce992a383c1a689098f0bb96078a75dbcbd6e",
  11: "7a501c68c1cbc90da7eb6276b48ce992a383c1a689098f0bb96078a75dbcbd6e",
};

describe("the body merge rule gate", () => {
  it("the corpus is the one the hashes were taken on", () => {
    expect(sha(CORPUS), "the corpus changed (fast-check or helpers/bodyMergeWriters.ts), not the merge: see CORPUS_SHA").toBe(CORPUS_SHA);
  });

  it("each rule's output is pinned: changing what mergeBody returns is a new rule", () => {
    const rules = Array.from({ length: CURRENT_BODY_MERGE_RULE }, (_, i) => (i + 1) as BodyMergeRule);
    expect(Object.keys(OUTPUT_SHA).map(Number), "pin the new rule's output hash here").toEqual(rules);
    for (const rule of rules) {
      const out = CORPUS.map(({ base, incoming, current }) => mergeBody(base, incoming, current, rule));
      expect(sha(out), `mergeBody under rule ${rule} returns something else: add rule ${CURRENT_BODY_MERGE_RULE + 1} (bodyMerge.ts CURRENT_BODY_MERGE_RULE) and a new data shape for it (spine/syncDataShape.ts BODY_MERGE_RULE_SINCE_SHAPE), keeping rule ${rule} as it was`).toBe(OUTPUT_SHA[rule]);
    }
  });

  // The corpus above is small notes; the limit on how much may differ (services/eventLog/bodyPatch.ts MAX_WORK, EDIT_WORK) only shows on a large one.
  it("how much may differ before it is a conflict is part of the rule: moving the limit is a new data shape", { timeout: 60_000 }, () => {
    /** One side rewrites `n` lines (`n` out and `n` in), a thousand lines between them stay; the other side changes one of those. */
    const conflicts = (n: number) => {
      const note = (word: string) => Array.from({ length: 1_000 }, (_, part) =>
        Array.from({ length: Math.floor(n / 1_000) + (part < n % 1_000 ? 1 : 0) }, (_, i) => `${word} ${part}-${i}\n`).join("") + "same\n").join("");
      const base = note("old");
      return mergeBody(base, note("new"), base.replace("same\n", "same, edited\n")).conflicts.length;
    };
    expect({ 1_872: conflicts(1_872), 1_873: conflicts(1_873) }).toEqual({ 1_872: 0, 1_873: 1 });
    /** One side rewrites ten lines, a kept one after each, in each of `parts` sections; the other side changes one of the last section's kept lines. */
    const manySmall = (parts: number) => {
      const note = (word: string, kept = "same") => Array.from({ length: parts }, (_, part) =>
        `part ${part}\n` + Array.from({ length: 10 }, (_, i) => `${word} ${part}-${i}\n${part === parts - 1 && i === 5 ? kept : "same"}\n`).join("")).join("");
      return mergeBody(note("old"), note("new"), note("old", "same, edited")).conflicts.length;
    };
    expect({ 3_120: manySmall(3_120), 3_121: manySmall(3_121) }).toEqual({ 3_120: 0, 3_121: 1 });
  });

  it("the current rule is tied to a data shape that every exchanging node of it holds", () => {
    const entries = TABLE;
    expect(entries.length, "BODY_MERGE_RULE_SINCE_SHAPE is read from syncDataShape.ts").toBeGreaterThan(0);
    for (const [rule, shape] of entries) expect(ruleAt(shape), `the refusal reads rule ${rule} at shape ${shape}`).toBe(shape <= SYNC_DATA_SHAPE_VERSION ? rule : null);
    expect(ruleAt(SYNC_DATA_SHAPE_VERSION), "a new merge rule takes a new data shape that the version has reached: add it to BODY_MERGE_RULE_SINCE_SHAPE and bump SYNC_DATA_SHAPE_VERSION").toBe(CURRENT_BODY_MERGE_RULE);
    expect(entries.at(-1)?.[0], "a new merge rule takes a new data shape: add it to BODY_MERGE_RULE_SINCE_SHAPE").toBe(CURRENT_BODY_MERGE_RULE);
    for (let i = 1; i < entries.length; i++) expect(entries[i]![1], `rule ${entries[i]![0]} has to bump the data shape over rule ${entries[i - 1]![0]}'s`).toBeGreaterThan(entries[i - 1]![1]);
    for (const [rule, shape] of entries) expect(shape, `rule ${rule}'s shape is above SYNC_DATA_SHAPE_VERSION: bump it`).toBeLessThanOrEqual(SYNC_DATA_SHAPE_VERSION);
  });

  it("a refusal of another data shape names each side's merge rule", () => {
    expect(mergeRulesOfShapes(SYNC_DATA_SHAPE_VERSION)).toBe(`body merge rule ${CURRENT_BODY_MERGE_RULE} there, ${CURRENT_BODY_MERGE_RULE} here`);
    expect(mergeRulesOfShapes(16)).toBe(`body merge rule unknown there, ${CURRENT_BODY_MERGE_RULE} here`);
    expect(mergeRulesOfShapes("37")).toBe(`body merge rule unknown there, ${CURRENT_BODY_MERGE_RULE} here`);
    // a newer node may be on a rule this node's table does not have yet: the refusal does not name this node's rule for it
    expect(mergeRulesOfShapes(SYNC_DATA_SHAPE_VERSION + 1)).toBe(`body merge rule unknown there, ${CURRENT_BODY_MERGE_RULE} here`);
  });

  it("a rule after the table began has its own numbered shape line, and no numbered line is ahead of the version", () => {
    const numbered = [...SHAPE_TEXT.matchAll(/^\/\/ (\d+) \((.*)$/gm)].map((m) => ({ shape: Number(m[1]), head: m[2]! }));
    const counts = new Map<number, number>();
    for (const { shape } of numbered) counts.set(shape, (counts.get(shape) ?? 0) + 1);
    expect([...counts].filter(([, n]) => n > 1).map(([shape]) => shape), "each data shape has one numbered line").toEqual([]);
    expect(numbered.filter((n) => n.shape > SYNC_DATA_SHAPE_VERSION).map((n) => n.shape), "a numbered line for a shape the version has not reached").toEqual([]);
    // Rule 4 is where the table began (it predates the gate; see BODY_MERGE_RULE_SINCE_SHAPE): every later rule bumps the shape on its own line.
    for (const [rule, shape] of TABLE) {
      if (rule <= 4) continue;
      expect(numbered.find((n) => n.shape === shape)?.head ?? "", `shape ${shape} is rule ${rule}'s: its numbered line starts "// ${shape} (body merge rule ${rule}"`).toMatch(new RegExp(`^body merge rule ${rule}\\b`));
    }
  });
});
