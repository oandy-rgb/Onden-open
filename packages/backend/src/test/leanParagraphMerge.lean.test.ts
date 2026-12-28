// 隨機對拍：段落合併的 Lean 模型（formal/lean/Onden/ParagraphMerge.lean，執行端 ParagraphRun.lean）與實作（services/noteMerge）。
// 底稿與各邊的版本由這裡造：段落、長得像的句子、清單、引用、程式碼區塊，每塊一到三行，塊與塊之間的空白不一，也會把一段改過搬到最前面或最後面。
// 「哪一段改成哪一段」沒有標準答案：模型（ParagraphPairing.lean）把像不像的判斷當成任意輸入，照抄拿到判斷之後的迴圈。這裡給它的是實作那一次
// 的判斷：沒改的段落（`keptPairs`）和 `lineUp` 配上的錨點（只給 `cutStretches` 一邊，沒有別邊可以照著切，回的 `lined` 就是 `lineUp` 的結果）。
// 「哪一段是刪掉的段落改過的樣子」也是輸入：攔下實作自己那一次 `removedYetShown` 的回傳給模型。比三件事：
//   1. 配對與切段：中間的配對（`lined`，`lineUp` 加 `cutAtShared`）和切完的各邊小段（含 `cutAsHeld` 照另一邊切法重切）都和模型一字不差。
//   2. 結果：`mergeParagraphs` 的內文、有沒有要問、給人選的版本和模型一樣（按 `splitUnits` 的段落比，段落間的空白不比）。實作另外幾個讀字的檢查
//      （模型當成任意的 `reject`）把答案退回整篇時，要和模型的整篇衝突一樣，而且只佔少數。
// 同一段裡逐行合併（lines.ts 的 `agreeOnLines`）：模型裡沒有，它合出來的各邊版本當成模型的輸入；它每合一段的行就是一次按段合併（一行＝一段），
// 那些也逐組照上面兩件比。
// `bound` 把字搬來搬去的小段黏起來：哪幾個黏在一起照抄實作的結果給模型（黏法是模型的 `groupAll`，黏之前的小段照樣一字不差）。
//   3. 逐行合併收不收：`gainsUntyped`、`losesUntouched` 和模型的 `gainsOk`、`losesOk` 答案相同，實作收下的每一邊兩道都過。
// 不比：段與段之間的空白、走搬移那條路的（某一邊有一段原字不動地換了位置；`composeMoved`）、`agreeOnLines` 怎麼認
// 「哪一段是哪一段」（模型當成任意輸入）、插入先後（重播的結果照抄給模型）。
// 這個檔只由 vitest.lean.config.ts 跑（`npm run test:lean`）；沒有 Lean 的機器整組略過，ONDEN_REQUIRE_LEAN=1 時改為失敗。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { replayMerge } from "../services/bodyReplay/index.js";
import { splitUnits, type BodyMerge, type Unit } from "../services/eventLog/index.js";
import { gainsUntyped, keyCounts, losesUntouched, travellersOf } from "../services/noteMerge/check.js";
import { composeWithWhole, keptPairs, type MergeSide } from "../services/noteMerge/compose.js";
import { cutStretches, type Stretch } from "../services/noteMerge/cut.js";
import { agreeOnLines } from "../services/noteMerge/lines.js";
import { composeMoved } from "../services/noteMerge/moved.js";
import { mergeParagraphs } from "../services/noteMerge/paragraphs.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";

/** 實作最近一次 `removedYetShown` 交出的東西：模型的 `asks` 就是它。 */
const asked = vi.hoisted(() => ({ last: [] as Array<{ key: string; remover: number; mover: number }> }));
vi.mock("../services/noteMerge/check.js", async (original) => {
  const real = await original<typeof import("../services/noteMerge/check.js")>();
  return { ...real, removedYetShown: (...args: Parameters<typeof real.removedYetShown>) => (asked.last = real.removedYetShown(...args)) };
});

const LEAN_DIR = fileURLToPath(new URL("../../../../formal/lean", import.meta.url));
const REQUIRED = process.env.ONDEN_REQUIRE_LEAN === "1";
const HAVE_LEAN = existsSync(join(LEAN_DIR, ".lake/build/lib/lean/Onden/ParagraphMerge.olean")) && spawnSync("lake", ["--version"], { cwd: LEAN_DIR }).status === 0;
const RUNS = Number(process.env.LEAN_DIFF_RUNS) > 0 ? Number(process.env.LEAN_DIFF_RUNS) : 3000;

/** 每幾組比一次逐行合併收不收的兩道檢查。 */
const GATE_EVERY = 8;

type Piece = { frm: number; len: number; now: string[] };
type Ask = { key: string; takeOut: boolean };
/** 一塊和它後面的空白。 */
type Block = { text: string; gap: string };
/** 底稿和每一邊的整篇。 */
type Case = { base: string; versions: string[]; origins: string[] };

/** 第 n 個漢字串：每個用過的字不重複，所以兩段之間沒有共同的字對。 */
const words = (n: number) => String.fromCharCode(...Array.from({ length: 12 }, (_, k) => 0x4e00 + ((n * 12 + k) % 0x5000)));
/** 第 n 塊，種類跟著 `kind`：段落、只差兩個字的同一句話（長得像）、清單、引用、程式碼區塊。 */
function block(n: number, kind: number): string {
  const text = words(n);
  if (kind === 1) return `記得問老師${text.slice(0, 2)}要怎麼準備`;
  if (kind === 2) return `- ${text}`;
  if (kind === 3) return `> ${text}`;
  if (kind === 4) return `\`\`\`\n${text}\n\`\`\``;
  return text;
}
/** 改寫：第一行內容（程式碼區塊是開頭記號的下一行）後面多打字（很像原本那段）。 */
function edited(text: string, side: number, more = ""): string {
  const lines = text.split("\n"), at = lines[0]!.startsWith("```") ? 1 : 0;
  lines[at] += "甲乙丙"[side] + more;
  return lines.join("\n");
}
/** 段落底下多打一行，仍在同一塊裡。 */
function addLine(text: string, line: string): string {
  const lines = text.split("\n");
  if (lines[0]!.startsWith("```")) lines.splice(lines.length - 1, 0, line);
  else lines.push(lines[0]!.startsWith(">") ? `> ${line}` : line);
  return lines.join("\n");
}
const textOf = (blocks: readonly Block[]) => blocks.map((b, i) => b.text + (i < blocks.length - 1 ? b.gap : "")).join("");
const GAPS = ["\n\n", "\n\n", "\n\n", "\n\n\n", "\n"];

type Op = { kind: "keep" | "edit" | "drop" | "rewrite" | "insert" | "line" | "editLine" | "moveFront" | "moveBack" | "space"; span: number; from: number; count: number };
const opArb: fc.Arbitrary<Op> = fc.record({
  kind: fc.oneof(
    { weight: 16, arbitrary: fc.constant("keep" as const) },
    { weight: 4, arbitrary: fc.constant("edit" as const) },
    { weight: 4, arbitrary: fc.constant("drop" as const) },
    { weight: 6, arbitrary: fc.constant("rewrite" as const) },
    { weight: 2, arbitrary: fc.constant("insert" as const) },
    { weight: 4, arbitrary: fc.constant("line" as const) },
    { weight: 2, arbitrary: fc.constant("editLine" as const) },
    { weight: 1, arbitrary: fc.constant("moveFront" as const) },
    { weight: 1, arbitrary: fc.constant("moveBack" as const) },
    { weight: 2, arbitrary: fc.constant("space" as const) },
  ),
  span: fc.integer({ min: 1, max: 3 }),
  // 幾邊從同一串「別人也打過的字」裡拿：同樣的打字、多打一段，`cutAsHeld` 才有事做
  from: fc.integer({ min: 0, max: 3 }),
  count: fc.integer({ min: 1, max: 5 }),
});

function versionOf(base: Block[], ops: Op[], side: number, kinds: readonly number[]): string {
  const out: Block[] = [], front: Block[] = [], back: Block[] = [];
  const used = new Set<string>();
  const add = (count: number, from: number) => {
    for (let k = from; k < from + count; k++) {
      const text = block(100 + k, kinds[k % kinds.length]!);
      if (used.has(text)) continue;
      used.add(text);
      out.push({ text, gap: "\n\n" });
    }
  };
  for (let i = 0; i < base.length; ) {
    const op = ops[i] ?? ops[0]!;
    const from = op.from + i * 3;
    const was = base[i]!;
    if (op.kind === "insert") add(op.count, from);
    if (op.kind === "keep" || op.kind === "insert") out.push(was);
    else if (op.kind === "edit") out.push({ ...was, text: edited(was.text, side) });
    else if (op.kind === "space") out.push({ ...was, gap: was.gap === "\n\n\n" ? "\n\n" : "\n\n\n" });
    // 段落底下多打一行；幾邊都在同一段打時，就是同一點兩邊加的行
    else if (op.kind === "line") out.push({ ...was, text: addLine(was.text, words(200 + op.from)) });
    else if (op.kind === "editLine") out.push({ ...was, text: edited(was.text, side, op.from ? "" : "丁") });
    // 改過、換到最前面或最後面（原字不動地搬走是搬移那條路，模型沒有）
    else if (op.kind === "moveFront") front.push({ text: edited(was.text, side), gap: "\n\n" });
    else if (op.kind === "moveBack") back.push({ text: edited(was.text, side), gap: "\n\n" });
    if (op.kind === "rewrite") {
      add(op.count, from);
      i += op.span;
    } else i++;
  }
  const last = ops[base.length]!;
  if (last.kind === "insert" || last.kind === "rewrite") add(last.count, last.from + base.length * 3);
  return textOf([...front, ...out, ...back].map((b, i, all) => (i < all.length - 1 && !b.gap ? { ...b, gap: "\n\n" } : b)));
}

const caseArb: fc.Arbitrary<Case> = fc
  .record({
    length: fc.integer({ min: 1, max: 6 }),
    // 每一段底稿幾行（單一換行）
    lines: fc.array(fc.integer({ min: 1, max: 3 }), { minLength: 6, maxLength: 6 }),
    // 每一塊的種類（block）；一半是一般段落
    kinds: fc.array(fc.oneof({ weight: 4, arbitrary: fc.constant(0) }, { weight: 4, arbitrary: fc.integer({ min: 1, max: 4 }) }), { minLength: 7, maxLength: 7 }),
    gaps: fc.array(fc.constantFrom(...GAPS), { minLength: 6, maxLength: 6 }),
    sides: fc.array(fc.array(opArb, { minLength: 7, maxLength: 7 }), { minLength: 2, maxLength: 3 }),
    origins: fc.shuffledSubarray(["a", "b", "c"], { minLength: 3, maxLength: 3 }),
  })
  .map(({ length, lines, kinds, gaps, sides, origins }) => {
    const blocks = Array.from({ length }, (_, i): Block => {
      let text = block(i, kinds[i]!);
      for (let k = 1; k < lines[i]!; k++) text = addLine(text, words(i + k * 20));
      return { text, gap: gaps[i]! };
    });
    const base = textOf(blocks);
    // 實作只看和底稿不同、彼此不同的版本
    const versions = [...new Set(sides.map((ops, k) => versionOf(blocks, ops, k, kinds)))].filter((v) => v !== base);
    return { base, versions, origins };
  })
  .filter((c) => c.versions.length >= 2);

/** 一次合併：底稿的段落（或行），和幾邊的版本（和底稿不同、彼此不同）。 */
type Input = { base: string[]; text: string; sides: MergeSide[] };

const unitsOf = (text: string) => splitUnits(text).units;
const keysOf = (text: string) => unitsOf(text).map((u) => u.key);
const sidesOf = (c: Case): MergeSide[] => c.versions.map((text, k) => ({ writer: { origin: c.origins[k]!, seq: 1 }, text }));
const differing = (base: string, sides: readonly MergeSide[]) => sides.filter((s, i) => s.text !== base && sides.findIndex((o) => o.text === s.text) === i);
const inputOf = (base: string, sides: readonly MergeSide[]): Input => ({ base: keysOf(base), text: base, sides: differing(base, sides) });

/**
 * 一組拆成要比的幾次合併。`whole`：整篇按段合的那一次，各邊是 `answerByParagraphs` 實際拿去合的版本（逐行合過；合出來的字多於各邊打的就
 * 退回原來的版本，和 paragraphs.ts 同一個條件）。`written`：逐行合過時，沒逐行合的那一次；讀字的檢查不收 `whole` 的答案時，實作改用這一次。
 * `lines`：逐行合併裡面對每一段的行做的合併。
 */
function inputsOf(c: Case): { whole: Input; written: Input | null; lines: Input[]; gates: Gate[] } {
  const base = c.base;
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
  return { whole: inputOf(base, sides), written: agreed ? inputOf(base, written) : null, lines: lines.filter((l) => l.sides.length > 1), gates: gatesOf(was, written, onLines) };
}

/** 一次「這一邊收不收」：`before` 是寫的版本，`now` 是拿來換它的；`kept`：實作收了它。`want`：實作的兩道檢查怎麼答。 */
type Gate = { base: string[]; before: string[]; now: string[]; others: string[][]; tok: Array<{ key: string; tokens: string[] }>; kept: boolean; want: { gains: boolean; loses: boolean } };

/** 逐行合過而換掉的每一邊（`kept`），加上拿下一邊的版本頂替這一邊（多半過不了），兩道檢查才都有過和不過。 */
function gatesOf(was: Unit[], written: readonly MergeSide[], onLines: readonly MergeSide[]): Gate[] {
  const count = travellersOf(was), keys = (units: readonly Unit[]) => units.map((u) => u.key);
  const texts = written.map((s) => unitsOf(s.text));
  return texts.flatMap((before, k) => {
    const others = texts.filter((_, o) => o !== k);
    const gate = (now: Unit[], kept: boolean): Gate => ({
      base: keys(was), before: keys(before), now: keys(now), others: others.map(keys), kept,
      tok: [...new Map([was, before, now, ...others].flat().map((u) => [u.key, u])).values()]
        .map((u) => ({ key: u.key, tokens: [...count([u])].flatMap(([token, n]) => Array<string>(n).fill(token)) })),
      want: { gains: !gainsUntyped(was, before, now, others), loses: !losesUntouched(was, before, now, others) },
    });
    const agreed = onLines[k]!.text !== written[k]!.text ? [gate(unitsOf(onLines[k]!.text), true)] : [];
    return [...agreed, ...(others.length ? [gate(others[0]!, false)] : [])];
  });
}

const placed = (s: Stretch): Piece => ({ frm: s.from, len: s.to - s.from, now: s.units.map((u) => u.key) });

/**
 * `lined`：模型的輸入，每邊照 `paragraphChanges` 取沒改的段落之間那幾塊，各塊配好對的小段（`cutStretches` 的 `lined`，還沒照另一邊重切）。`cut`：實作把各邊一起切的結果。
 * 某一邊有一段原字不動地換了位置（`paragraphChanges` 回 null）時交 null：那一組走搬移，模型沒有。
 */
function implCut(c: Input): { lined: Piece[][]; cut: Stretch[][]; given: LeanSide[]; splitBeside: boolean } | null {
  const base = unitsOf(c.text);
  const sides: Stretch[][] = [];
  const given: LeanSide[] = [];
  const alone: number[] = []; // 每一邊單獨配對有幾個小段
  for (const s of c.sides) {
    const units = unitsOf(s.text);
    const kept = keptPairs(base, units);
    if (!kept) return null;
    const out: Stretch[] = [];
    let i = 0, j = 0;
    for (const [bi, sj] of [...kept, [base.length, units.length] as const]) {
      if (bi > i || sj > j) out.push({ from: i, to: bi, units: units.slice(j, sj) });
      [i, j] = [bi + 1, sj + 1];
    }
    const gone = new Set<string>(), came = new Set<string>();
    for (const stretch of out) {
      const net = keyCounts(stretch.units);
      for (const u of base.slice(stretch.from, stretch.to)) net.set(u.key, (net.get(u.key) ?? 0) - 1);
      for (const [key, n] of net) if (n) (n > 0 ? came : gone).add(key);
    }
    if ([...came].some((key) => gone.has(key))) return null;
    sides.push(out);
    // 只給這一邊：沒有別邊可以照著切，`lined` 就是 `lineUp` 的結果。一段對一段的小段是錨點
    const paired = cutStretches(base, [out]).lined[0]!;
    alone.push(paired.flat().length);
    const anchors = paired.map((pieces, at) => {
      let j = 0;
      return { frm: out[at]!.from, at: pieces.flatMap((p) => {
        const here: Array<[number, number]> = p.was.length === 1 && p.now.length === 1 ? [[p.from - out[at]!.from, j]] : [];
        j += p.now.length;
        return here;
      }) };
    });
    given.push({ text: units.map((u) => u.key), kept, anchors });
  }
  const { lined: pairs, stretches } = cutStretches(base, sides);
  const lined = pairs.map((side) => side.flat().map(({ from, was, now }) => ({ frm: from, len: was.length, now: now.map((u) => u.key) })));
  return { lined, cut: stretches, given, splitBeside: lined.some((side, k) => side.length > alone[k]!) };
}

/** 實作在這一組上認出「刪掉又出現」的那幾段。 */
function asksOf(c: Input): Ask[] {
  asked.last = [];
  composeWithWhole(c.text, c.sides);
  return asked.last.map((r) => ({ key: r.key, takeOut: r.remover < r.mover }));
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
type LeanResult = { lined: Piece[][]; cut: Piece[][]; answer: Answer | null; whole: Answer };

type LeanSide = { text: string[]; kept: Array<[number, number]>; anchors: Array<{ frm: number; at: Array<[number, number]> }> };
type LeanCase = { base: string[]; sides: LeanSide[]; bound: Array<Array<[number, number]>>; order: Array<[number, number]>; asks: Ask[] };

const leanCase = (c: Input, { given, cut }: { given: LeanSide[]; cut: Stretch[][] }): LeanCase => ({
  base: c.base,
  sides: given,
  bound: cut.map((side) => side.map((s): [number, number] => [s.to - s.from, s.units.length])),
  order: orderOf(c, cut),
  asks: asksOf(c),
});

function runLean(cases: LeanCase[], gates: Gate[] = []): { results: LeanResult[]; gates: Array<{ gains: boolean; loses: boolean }> } {
  const dir = mkdtempSync(join(tmpdir(), "onden-paragraph-"));
  try {
    const file = join(dir, "cases.json");
    writeFileSync(file, JSON.stringify({ cases, gates }));
    const run = spawnSync("lake", ["env", "lean", "--run", "Onden/ParagraphRun.lean", file], { cwd: LEAN_DIR, encoding: "utf8", maxBuffer: 1 << 28 });
    if (run.status !== 0) throw new Error(`ParagraphRun.lean: ${run.error?.message ?? run.stderr}${run.stdout.slice(0, 500)}`);
    return JSON.parse(run.stdout) as ReturnType<typeof runLean>;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const shown = (m: BodyMerge): Answer => ({ merged: keysOf(m.merged), clean: m.clean, offered: m.conflicts.map((c) => keysOf(c.current)) });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const canonical = (a: Answer): Answer => ({ merged: a.merged, clean: a.clean, offered: a.offered });

/** 每一組餵兩邊、逐組比；交出各種情形走到幾次。 */
function compare(cases: Case[], replay: string) {
  const tally = { 合好: 0, 要問: 0, 整篇要問: 0, 模型答不出: 0, 走搬移不比: 0, 從旁邊切開: 0, 照另一邊重切: 0, 黏起來: 0, 讀字的檢查退回: 0, 逐行合過: 0, 逐行合完不到兩版: 0, 段落裡的行: 0, "刪掉又出現：拿掉": 0, "刪掉又出現：照留": 0, 逐行收下: 0, 不該收的: 0 };
  // `given`：交給實作的版本。整篇那一次是原始版本，比的是使用者拿到的答案，不是把逐行合過的版本再合一次
  const inputs: Array<Input & { given: MergeSide[]; where: () => string; lines: boolean; written?: Input; impl: NonNullable<ReturnType<typeof implCut>> }> = [];
  const gates: Array<Gate & { where: () => string }> = [];
  const push = (c: Input & { given: MergeSide[]; where: () => string; lines: boolean; written?: Input }) => {
    const impl = implCut(c);
    if (impl) inputs.push({ ...c, impl });
    else tally.走搬移不比++;
  };
  cases.forEach((c, i) => {
    const where = () => `${replay}，第 ${i} 組 ${JSON.stringify(c)}`;
    const { whole, written, lines, gates: here } = inputsOf(c);
    // 模型那邊數字是直譯的，每一組都比太慢
    if (i % GATE_EVERY === 0) gates.push(...here.map((g) => ({ ...g, where })));
    if (written) tally.逐行合過++;
    tally.段落裡的行 += lines.length;
    for (const l of lines) push({ ...l, given: l.sides, where, lines: true });
    if (whole.sides.length > 1) {
      push({ ...whole, given: sidesOf(c), where, lines: false, written: written ?? undefined });
      return;
    }
    // 逐行合完各邊一樣了：沒有按段合的事可做，答案就是那一版
    tally.逐行合完不到兩版++;
    expect(mergeParagraphs(c.base, sidesOf(c)), where()).toEqual({ merged: whole.sides[0]?.text ?? c.base, clean: true, conflicts: [] });
  });
  const first = runLean(inputs.map((c) => leanCase(c, c.impl)), gates), lean = first.results;
  gates.forEach((g, i) => {
    expect(first.gates[i], `收不收的檢查不同\n${g.where()} ${JSON.stringify(g)}`).toEqual(g.want);
    if (g.kept) expect(g.want, `收了過不了檢查的一邊\n${g.where()}`).toEqual({ gains: true, loses: true });
    tally[g.kept ? "逐行收下" : "不該收的"] += g.kept || !g.want.gains || !g.want.loses ? 1 : 0;
  });
  const again = inputs.flatMap((c, i) => {
    const impl = c.written && implCut(c.written);
    return impl ? [{ i, lean: leanCase(c.written!, impl) }] : [];
  });
  const asWritten = new Map(runLean(again.map((a) => a.lean)).results.map((result, k) => [again[k]!.i, result]));
  inputs.forEach((c, i) => {
    const where = () => `${c.where()}，比的是${c.lines ? "一段裡的行" : "整篇"} ${JSON.stringify({ base: c.text, sides: c.sides })}`;
    const model = lean[i]!;
    const { lined } = c.impl;
    const pieces = (sides: Piece[][]) => sides.map((side) => side.map((p) => ({ frm: p.frm, len: p.len, now: p.now })));
    expect(pieces(model.lined), `配對不同\n${where()}`).toEqual(lined);
    if (c.impl.splitBeside) tally.從旁邊切開++;
    const cut = c.impl.cut.map((side) => side.map(placed));
    expect(pieces(model.cut), `切段不同\n${where()}`).toEqual(cut);
    if (model.cut.some((side, k) => side.length > lined[k]!.length)) tally.照另一邊重切++;
    if (model.cut.some((side, k) => side.length < lined[k]!.length)) tally.黏起來++;
    const merged = mergeParagraphs(c.text, c.given);
    if (!model.answer) {
      // 某一段會顯示兩次：段落合併這條路也要說答不出來（`mergeParagraphs` 接著走搬移那條路，模型裡沒有）
      expect(composeWithWhole(c.text, c.sides), `模型答不出、實作答了\n${where()}`).toBeNull();
      tally.模型答不出++;
      return;
    }
    expect(composeWithWhole(c.text, c.sides), `模型答得出、實作答不出\n${where()}`).not.toBeNull();
    expect(merged, `實作答不出\n${where()}`).not.toBeNull();
    const got = shown(merged!), want = canonical(model.answer), other = asWritten.get(i);
    const isWhole = same(got, canonical((other ?? model).whole));
    if (!same(got, want) && (isWhole || (other?.answer && same(got, canonical(other.answer))))) tally.讀字的檢查退回++;
    else expect(got, `結果不同\n${where()}`).toEqual(want);
    tally[isWhole ? "整篇要問" : got.clean ? "合好" : "要問"]++;
    // 只數答案真的照那一步走的：退回整篇的不算
    if (!isWhole && same(got, want)) for (const a of asksOf(c)) tally[a.takeOut ? "刪掉又出現：拿掉" : "刪掉又出現：照留"]++;
  });
  return { tally, compared: inputs.length };
}

/** #3732 的審查找到、模型少了那一步時和實作不同的那一類：一邊刪掉一段，另一邊在那段前面多打字、搬到最前面。兩種先後各一組。 */
const RETURNED: Case[] = [["準備簡報", "買牛奶開會討論看醫生明天早上\n\n準備簡報"], ["買牛奶開會討論看醫生明天早上\n\n準備簡報", "準備簡報"]].map((versions) => ({
  base: "準備簡報\n\n開會討論看醫生明天早上",
  versions,
  origins: ["a", "b"],
}));

/** `by_count_loses_cover` 的形狀：甲改第 2–3 段、乙改第 3–4 段，段數相同但不是同樣的段。隨機組不是每顆種子都造得出來。 */
const BY_COUNT: Case[] = [{
  base: [0, 1, 2, 3].map(words).join("\n\n"),
  versions: [[words(0), words(10), words(11), words(12), words(13), words(3)], [words(0), words(1), words(10), words(11), words(12)]].map((v) => v.join("\n\n")),
  origins: ["a", "b"],
}];

/** 一邊改了短短的一段、底下又打一段，另一邊也打了那一段：`lineUp` 配不上那一小段，`cutAtShared` 照另一邊把新的那段切開。 */
const BESIDE: Case[] = [{
  base: "一二",
  versions: ["三四\n\n開會討論看醫生明天早上", "一二\n\n開會討論看醫生明天早上"],
  origins: ["a", "b"],
}];

if (!HAVE_LEAN && REQUIRED) {
  describe("段落合併對拍", () => it("需要 Lean", () => expect.fail(`ONDEN_REQUIRE_LEAN=1，但沒有 lake 或還沒在 ${LEAN_DIR} 裡 lake build`)));
}

describe.skipIf(!HAVE_LEAN)("段落合併：Lean 模型 ＝ noteMerge（沒有 Lean 時略過）", () => {
  it("刪掉的段落又出現就改成問人（固定例子）", { timeout: 120_000 }, () => {
    const { tally } = compare(RETURNED, "固定例子");
    // 刪的那一邊優先：拿掉；多打字的那一邊優先：照留
    expect([tally["刪掉又出現：拿掉"], tally["刪掉又出現：照留"]], JSON.stringify(tally)).toEqual([1, 1]);
  });

  it("兩邊換掉的段數相同、但不是同樣的段（固定例子）", { timeout: 120_000 }, () => {
    expect(compare(BY_COUNT, "固定例子").compared).toBe(1);
  });

  it("新打的那一段另一邊也有：從旁邊切開（固定例子）", { timeout: 120_000 }, () => {
    expect(compare(BESIDE, "固定例子").tally.從旁邊切開).toBe(1);
  });

  it(`隨機 ${RUNS} 組：切段與結果`, { timeout: 600_000 }, () => {
    const cases = fc.sample(caseArb, { seed: PROPS_SEED, numRuns: RUNS });
    const { tally, compared } = compare(cases, `replay: PROPS_SEED=${PROPS_SEED} LEAN_DIFF_RUNS=${RUNS}`);
    console.log(`段落合併對拍：${cases.length} 組、比了 ${compared} 次合併，${Object.entries(tally).map(([k, n]) => `${k} ${n}`).join("、")}`);
    // 產生器要真的走到每一種
    for (const k of ["合好", "要問", "照另一邊重切", "逐行合過", "段落裡的行"] as const) expect(tally[k], k).toBeGreaterThan(cases.length / 100);
    // 兩種結果分開要求：合在一起數，一種壞掉（退回整篇）另一種照樣讓它綠
    for (const k of ["從旁邊切開", "刪掉又出現：拿掉", "刪掉又出現：照留", "逐行收下", "不該收的"] as const) expect(tally[k], k).toBeGreaterThan(0);
    for (const [what, pattern] of [["長得像", /記得問老師/], ["清單", /^- /m], ["引用", /^> /m], ["程式碼", /^```/m], ["寬空白", /\n\n\n/]] as const) {
      expect(cases.filter((c) => pattern.test(c.base)).length, what).toBeGreaterThan(cases.length / 100);
    }
    expect(tally.讀字的檢查退回).toBeLessThan(compared / 20);
    expect(tally.走搬移不比).toBeLessThan(compared / 5);
  });
});
