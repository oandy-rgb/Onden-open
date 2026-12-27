// 隨機對拍：段落合併的 Lean 模型（formal/lean/Onden/ParagraphMerge.lean，執行端 ParagraphRun.lean）與實作（services/noteMerge）。
// 底稿與各邊的版本由這裡造（段落一到三行）。「哪一段改成哪一段」模型當成輸入、不模仿 cut.ts 的 lineUp 怎麼猜，所以餵給它的就是實作猜出來的配對（`cutStretches` 的 `lined`）
// （`lineUp` 找得有距離上限，跳過配對時也看下兩段，猜的不一定是造版本時的那一個）。段落是互不相像的隨機漢字串。比兩件事：
//   1. 切段：`cutStretches` 切出來的各邊小段（含 `cutAsHeld` 照另一邊切法重切）和模型一字不差。
//   2. 結果：`mergeParagraphs` 的內文、有沒有要問、給人選的版本和模型一樣。實作另外幾個讀字的檢查（模型當成任意的 `reject`）
//      把答案退回整篇時，要和模型的整篇衝突一樣，而且只佔少數。
// 同一段裡逐行合併（lines.ts 的 `agreeOnLines`）：模型裡沒有，它合出來的各邊版本當成模型的輸入；它每合一段的行就是一次按段合併（一行＝一段），
// 那些也逐組照上面兩件比。
// 不比：段與段之間的空白、搬移（`composeMoved`、`bound` 把搬過字的小段黏起來）、`agreeOnLines` 怎麼認「哪一段是哪一段」與要不要收逐行的結果、
// 插入先後（重播的結果照抄給模型）。
// 這個檔只由 vitest.lean.config.ts 跑（`npm run test:lean`）；沒有 Lean 的機器整組略過，ONDEN_REQUIRE_LEAN=1 時改為失敗。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { replayMerge } from "../services/bodyReplay/index.js";
import { splitUnits, type BodyMerge } from "../services/eventLog/index.js";
import { gainsUntyped } from "../services/noteMerge/check.js";
import { composeWithWhole, keptPairs, type MergeSide } from "../services/noteMerge/compose.js";
import { cutStretches, type Stretch } from "../services/noteMerge/cut.js";
import { agreeOnLines } from "../services/noteMerge/lines.js";
import { composeMoved } from "../services/noteMerge/moved.js";
import { mergeParagraphs } from "../services/noteMerge/paragraphs.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";

const LEAN_DIR = fileURLToPath(new URL("../../../../formal/lean", import.meta.url));
const REQUIRED = process.env.ONDEN_REQUIRE_LEAN === "1";
const HAVE_LEAN = existsSync(join(LEAN_DIR, ".lake/build/lib/lean/Onden/ParagraphMerge.olean")) && spawnSync("lake", ["--version"], { cwd: LEAN_DIR }).status === 0;
const RUNS = Number(process.env.LEAN_DIFF_RUNS) > 0 ? Number(process.env.LEAN_DIFF_RUNS) : 3000;

type Piece = { frm: number; len: number; now: string[] };
/** 一邊的一個版本：整篇的段落。 */
type Version = { units: string[] };
type Case = { base: string[]; versions: Version[]; origins: string[] };

/** 第 n 個漢字串：每個用過的字不重複，所以兩段之間沒有共同的字對。 */
const paragraph = (n: number) => String.fromCharCode(...Array.from({ length: 12 }, (_, k) => 0x4e00 + ((n * 12 + k) % 0x5000)));
/** 改寫：後面多一個字（很像原本那段）。 */
const edited = (text: string, side: number) => text + "甲乙丙"[side];

type Op = { kind: "keep" | "edit" | "drop" | "rewrite" | "insert" | "line" | "editLine"; span: number; from: number; count: number };
const opArb: fc.Arbitrary<Op> = fc.record({
  kind: fc.oneof(
    { weight: 6, arbitrary: fc.constant("keep" as const) },
    { weight: 2, arbitrary: fc.constant("edit" as const) },
    { weight: 1, arbitrary: fc.constant("drop" as const) },
    { weight: 3, arbitrary: fc.constant("rewrite" as const) },
    { weight: 1, arbitrary: fc.constant("insert" as const) },
    { weight: 2, arbitrary: fc.constant("line" as const) },
    { weight: 1, arbitrary: fc.constant("editLine" as const) },
  ),
  span: fc.integer({ min: 1, max: 3 }),
  // 幾邊從同一串「別人也打過的字」裡拿：同樣的打字、多打一段，`cutAsHeld` 才有事做
  from: fc.integer({ min: 0, max: 3 }),
  count: fc.integer({ min: 1, max: 5 }),
});

function versionOf(base: string[], ops: Op[], side: number): Version {
  const units: string[] = [];
  const used = new Set<string>();
  const add = (count: number, from: number) => {
    for (let k = from; k < from + count; k++) {
      const text = paragraph(100 + k);
      if (used.has(text)) continue;
      used.add(text);
      units.push(text);
    }
  };
  for (let i = 0; i < base.length; ) {
    const op = ops[i] ?? ops[0]!;
    const from = op.from + i * 3;
    if (op.kind === "insert") add(op.count, from);
    if (op.kind === "keep" || op.kind === "insert") units.push(base[i++]!);
    else if (op.kind === "edit") units.push(edited(base[i++]!, side));
    // 段落底下多打一行；幾邊都在同一段打時，就是同一點兩邊加的行
    else if (op.kind === "line") units.push(`${base[i++]!}\n${paragraph(200 + op.from)}`);
    else if (op.kind === "editLine") {
      const [first, ...rest] = base[i++]!.split("\n");
      units.push([edited(first!, side), ...rest].join("\n"));
    }
    else if (op.kind === "drop") i++;
    else {
      add(op.count, from);
      i += op.span;
    }
  }
  const last = ops[base.length]!;
  if (last.kind === "insert" || last.kind === "rewrite") add(last.count, last.from + base.length * 3);
  return { units };
}

const caseArb: fc.Arbitrary<Case> = fc
  .record({
    length: fc.integer({ min: 1, max: 6 }),
    // 每一段底稿幾行（單一換行）
    lines: fc.array(fc.integer({ min: 1, max: 3 }), { minLength: 6, maxLength: 6 }),
    sides: fc.array(fc.array(opArb, { minLength: 7, maxLength: 7 }), { minLength: 2, maxLength: 3 }),
    origins: fc.shuffledSubarray(["a", "b", "c"], { minLength: 3, maxLength: 3 }),
  })
  .map(({ length, lines, sides, origins }) => {
    const base = Array.from({ length }, (_, i) => Array.from({ length: lines[i]! }, (_, k) => paragraph(i + k * 20)).join("\n"));
    const versions = sides.map((ops, k) => versionOf(base, ops, k));
    const text = (v: { units: string[] }) => v.units.join("\n\n");
    // 實作只看和底稿不同、彼此不同的版本
    const seen = new Set([base.join("\n\n")]);
    return { base, versions: versions.filter((v) => !seen.has(text(v)) && !!seen.add(text(v))), origins };
  })
  .filter((c) => c.versions.length >= 2);

/** 一次合併：底稿的段落（或行），和幾邊的版本（和底稿不同、彼此不同）。 */
type Input = { base: string[]; sides: MergeSide[] };

const unitsOf = (text: string) => splitUnits(text).units;
const sidesOf = (c: Case): MergeSide[] => c.versions.map((v, k) => ({ writer: { origin: c.origins[k]!, seq: 1 }, text: v.units.join("\n\n") }));
const differing = (base: string, sides: readonly MergeSide[]) => sides.filter((s, i) => s.text !== base && sides.findIndex((o) => o.text === s.text) === i);
const inputOf = (base: string, sides: readonly MergeSide[]): Input => ({ base: unitsOf(base).map((u) => u.key), sides: differing(base, sides) });

/**
 * 一組拆成要比的幾次合併。`whole`：整篇按段合的那一次，各邊是 `answerByParagraphs` 實際拿去合的版本（逐行合過；合出來的字多於各邊打的就
 * 退回原來的版本，和 paragraphs.ts 同一個條件）。`written`：逐行合過時，沒逐行合的那一次；讀字的檢查不收 `whole` 的答案時，實作改用這一次。
 * `lines`：逐行合併裡面對每一段的行做的合併。
 */
function inputsOf(c: Case): { whole: Input; written: Input | null; lines: Input[] } {
  const base = c.base.join("\n\n");
  const written = differing(base, sidesOf(c));
  const lines: Input[] = [];
  const onLines = agreeOnLines(base, written, (b, s) => {
    lines.push(inputOf(b, s));
    return mergeParagraphs(b, s);
  });
  const merge = onLines === written ? null : (composeWithWhole(base, onLines)?.answer ?? composeMoved(base, onLines)?.merge);
  const was = unitsOf(base);
  const back = !!merge && gainsUntyped(was, was, unitsOf(merge.merged), written.map((s) => unitsOf(s.text)));
  const sides = back ? written : onLines;
  const agreed = sides.some((s, k) => s.text !== written[k]!.text);
  return { whole: inputOf(base, sides), written: agreed ? inputOf(base, written) : null, lines: lines.filter((l) => l.sides.length > 1) };
}

const placed = (s: Stretch): Piece => ({ frm: s.from, len: s.to - s.from, now: s.units.map((u) => u.key) });

/**
 * `lined`：模型的輸入，每邊照 `paragraphChanges` 取沒改的段落之間那幾塊，各塊配好對的小段（`cutStretches` 的 `lined`，還沒照另一邊重切）。`cut`：實作把各邊一起切的結果。
 */
function implCut(c: Input): { lined: Piece[][][]; cut: Stretch[][] } {
  const base = unitsOf(c.base.join("\n\n"));
  const sides = c.sides.map((s) => {
    const units = unitsOf(s.text);
    const out: Stretch[] = [];
    let i = 0, j = 0;
    for (const [bi, sj] of [...keptPairs(base, units)!, [base.length, units.length] as const]) {
      if (bi > i || sj > j) out.push({ from: i, to: bi, units: units.slice(j, sj) });
      [i, j] = [bi + 1, sj + 1];
    }
    return out;
  });
  const { lined: pairs, stretches } = cutStretches(base, sides);
  const lined = pairs.map((side) => side.map((pieces) => pieces.map(({ from, was, now }) => ({ frm: from, len: was.length, now: now.map((u) => u.key) }))));
  return { lined, cut: stretches };
}

/** 配對是輸入，但要是這個版本的配對：照小段換掉底稿得回整篇，一段不多一段不少。 */
function rebuilt(base: string[], pieces: Piece[]): string[] {
  const out: string[] = [];
  let at = 0;
  for (const p of pieces) {
    out.push(...base.slice(at, p.frm), ...p.now);
    at = p.frm + p.len;
  }
  return [...out, ...base.slice(at)];
}

/** 插入的先後，照 compose.ts 的 `insertionOrder` 用重播算（模型把它當輸入）。 */
function orderOf(c: Input, cut: Stretch[][]): Array<[number, number]> {
  const replaced = cut.flat().filter((s) => s.to > s.from).sort((a, b) => a.from - b.from);
  const spans: Array<{ from: number; to: number }> = [];
  for (const s of replaced) {
    const last = spans.at(-1);
    if (last && s.from < last.to) last.to = Math.max(last.to, s.to);
    else spans.push({ from: s.from, to: s.to });
  }
  const runs: Array<[number, number]> = [];
  const edits = cut.flatMap((stretches, side) => {
    const at = [...new Set(stretches.filter((s) => s.to === s.from && !spans.some((p) => p.from < s.from && s.from < p.to)).map((s) => s.from))].sort((a, b) => a - b);
    const ops = at.map((from) => {
      runs.push([from, side]);
      return [from, 0, String.fromCharCode(0x100 + runs.length - 1)] as [number, number, string];
    });
    const { origin, seq } = c.sides[side]!.writer;
    return ops.length ? [{ key: `s:${origin}:${seq}:1`, parents: ["base"], ops }] : [];
  });
  const replayed = replayMerge({ base: { key: "base", text: "=".repeat(c.base.length) }, edits });
  if (!replayed.ok) throw new Error(replayed.reason);
  return [...replayed.text].filter((ch) => ch !== "=").map((ch) => runs[ch.charCodeAt(0) - 0x100]!);
}

type Answer = { merged: string[]; clean: boolean; offered: string[][] };
type LeanResult = { cut: Piece[][]; answer: Answer | null; whole: Answer };

function runLean(cases: Array<{ base: string[]; sides: Piece[][][]; order: Array<[number, number]> }>): LeanResult[] {
  const dir = mkdtempSync(join(tmpdir(), "onden-paragraph-"));
  try {
    const file = join(dir, "cases.json");
    writeFileSync(file, JSON.stringify({ cases }));
    const run = spawnSync("lake", ["env", "lean", "--run", "Onden/ParagraphRun.lean", file], { cwd: LEAN_DIR, encoding: "utf8", maxBuffer: 1 << 28 });
    if (run.status !== 0) throw new Error(`ParagraphRun.lean: ${run.error?.message ?? run.stderr}${run.stdout.slice(0, 500)}`);
    return (JSON.parse(run.stdout) as { results: LeanResult[] }).results;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const parts = (text: string) => text.split("\n\n").map((p) => p.trim()).filter(Boolean);
const shown = (m: BodyMerge): Answer => ({ merged: parts(m.merged), clean: m.clean, offered: m.conflicts.map((c) => parts(c.current)) });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const canonical = (a: Answer): Answer => ({ merged: a.merged, clean: a.clean, offered: a.offered });

if (!HAVE_LEAN && REQUIRED) {
  describe("段落合併對拍", () => it("需要 Lean", () => expect.fail(`ONDEN_REQUIRE_LEAN=1，但沒有 lake 或還沒在 ${LEAN_DIR} 裡 lake build`)));
}

describe.skipIf(!HAVE_LEAN)("段落合併：Lean 模型 ＝ noteMerge（沒有 Lean 時略過）", () => {
  it(`隨機 ${RUNS} 組：切段與結果`, { timeout: 600_000 }, () => {
    const cases = fc.sample(caseArb, { seed: PROPS_SEED, numRuns: RUNS });
    const tally = { 合好: 0, 要問: 0, 整篇要問: 0, 模型答不出: 0, 照另一邊重切: 0, 讀字的檢查退回: 0, 逐行合過: 0, 逐行合完不到兩版: 0, 段落裡的行: 0 };
    // `given`：交給實作的版本。整篇那一次是原始版本，比的是使用者拿到的答案，不是把逐行合過的版本再合一次
    const inputs: Array<Input & { given: MergeSide[]; where: () => string; lines: boolean; written?: Input }> = [];
    cases.forEach((c, i) => {
      const where = () => `replay: PROPS_SEED=${PROPS_SEED} LEAN_DIFF_RUNS=${RUNS}，第 ${i} 組 ${JSON.stringify(c)}`;
      const { whole, written, lines } = inputsOf(c);
      if (written) tally.逐行合過++;
      tally.段落裡的行 += lines.length;
      for (const l of lines) inputs.push({ ...l, given: l.sides, where, lines: true });
      if (whole.sides.length > 1) {
        inputs.push({ ...whole, given: sidesOf(c), where, lines: false, written: written ?? undefined });
        return;
      }
      // 逐行合完各邊一樣了：沒有按段合的事可做，答案就是那一版
      tally.逐行合完不到兩版++;
      const base = c.base.join("\n\n");
      expect(mergeParagraphs(base, sidesOf(c)), where()).toEqual({ merged: whole.sides[0]?.text ?? base, clean: true, conflicts: [] });
    });
    const impl = inputs.map((c) => {
      const { lined, cut } = implCut(c);
      return { lined, cut, order: orderOf(c, cut) };
    });
    const lean = runLean(inputs.map((c, i) => ({ base: c.base, sides: impl[i]!.lined, order: impl[i]!.order })));
    const again = inputs.flatMap((c, i) => (c.written ? [{ i, c: c.written, ...implCut(c.written) }] : []));
    const asWritten = new Map(runLean(again.map(({ c, lined, cut }) => ({ base: c.base, sides: lined, order: orderOf(c, cut) }))).map((result, k) => [again[k]!.i, result]));
    inputs.forEach((c, i) => {
      const where = () => `${c.where()}，比的是${c.lines ? "一段裡的行" : "整篇"} ${JSON.stringify({ base: c.base, sides: c.sides })}`;
      const model = lean[i]!;
      const { lined } = impl[i]!;
      lined.forEach((side, k) => expect(rebuilt(c.base, side.flat()), `配對湊不回那一版\n${where()}`).toEqual(unitsOf(c.sides[k]!.text).map((u) => u.key)));
      const cut = impl[i]!.cut.map((side) => side.map(placed));
      expect(model.cut.map((side) => side.map((p) => ({ frm: p.frm, len: p.len, now: p.now }))), `切段不同\n${where()}`).toEqual(cut);
      if (model.cut.some((side, k) => side.length > lined[k]!.flat().length)) tally.照另一邊重切++;
      // 證明的前提：同一邊在同一個位置只有一筆插入
      for (const side of model.cut) {
        const at = side.filter((p) => p.len === 0).map((p) => p.frm);
        expect(new Set(at).size, `同一個位置兩筆插入\n${where()}`).toBe(at.length);
      }
      const base = c.base.join("\n\n");
      const merged = mergeParagraphs(base, c.given);
      if (!model.answer) {
        // 某一段會顯示兩次：段落合併這條路也要說答不出來（`mergeParagraphs` 接著走搬移那條路，模型裡沒有）
        expect(composeWithWhole(base, c.sides), `模型答不出、實作答了\n${where()}`).toBeNull();
        tally.模型答不出++;
        return;
      }
      expect(merged, `實作答不出\n${where()}`).not.toBeNull();
      const got = shown(merged!), want = canonical(model.answer), other = asWritten.get(i);
      const isWhole = same(got, canonical((other ?? model).whole));
      if (!same(got, want) && (isWhole || (other?.answer && same(got, canonical(other.answer))))) tally.讀字的檢查退回++;
      else expect(got, `結果不同\n${where()}`).toEqual(want);
      tally[isWhole ? "整篇要問" : got.clean ? "合好" : "要問"]++;
    });
    console.log(`段落合併對拍：${cases.length} 組、比了 ${inputs.length} 次合併，${Object.entries(tally).map(([k, n]) => `${k} ${n}`).join("、")}`);
    // 產生器要真的走到每一種
    for (const k of ["合好", "要問", "照另一邊重切", "逐行合過", "段落裡的行"] as const) expect(tally[k], k).toBeGreaterThan(cases.length / 100);
    expect(tally.讀字的檢查退回).toBeLessThan(inputs.length / 20);
  });
});
