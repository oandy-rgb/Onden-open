// 隨機對拍：搬動段落的 Lean 模型（formal/lean/Onden/ParagraphMoves.lean，執行端 MovesRun.lean）與實作（services/noteMerge/moved.ts、moveClash.ts）。
// 底稿與各邊的版本由這裡造：幾段與標題，各邊搬一段或一節（有些附紀錄與拖動時間）、改字、多打一行、加段、刪段、併段、切段。
// 模型的輸入是「誰搬了哪一段」（紀錄或看字猜的）、沒搬的段落怎麼配、兩個讀字的判斷。比四件事，對的都是實作自己的函式：
//   1. `moveBeatsJoin`：併段撞上搬移，各邊的段落換成什麼。
//   2. `readSide`：每一邊哪段配哪段、沒配到的塊、搬了哪幾段、順序。
//   3. `laterMoveStands` + `movedOrder`：排出來的底稿順序，或排不出來。
//   4. `composeMoved` 真正拿去合併的底稿與各邊（攔下它那兩次 `composeWithWhole`）：模型的重排一字不差；模型說合不起來的，實作也沒走到合併。
// 不比：之後的段落合併（leanParagraphMerge.lean.test.ts）、按詞數的檢查與兩種先後要一致（`countsHold`、`composeMoved` 尾段）、搬移通知、段與段之間的空白。
// `readSide` 等沒有匯出：讀 moved.ts 原文、加一行匯出、放到暫時資料夾裡載入，不改產品程式。
// 這個檔只由 vitest.lean.config.ts 跑（`npm run test:lean`）；沒有 Lean 的機器整組略過，ONDEN_REQUIRE_LEAN=1 時改為失敗。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { movedParagraphs, type Drag } from "../services/blockMoves/index.js";
import { splitUnits, type Doc, type Unit } from "../services/eventLog/index.js";
import { keptPairs, type MergeSide } from "../services/noteMerge/compose.js";
import { sameByLines } from "../services/noteMerge/lines.js";
import { moveBeatsJoin } from "../services/noteMerge/moveClash.js";
import { headingLevel, recordedMoves, recordsFor } from "../services/noteMerge/recorded.js";
import { composeMoved } from "../services/noteMerge/moved.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";

/** `composeMoved` 拿去合併的東西：`[底稿, 各邊]`。 */
const composed = vi.hoisted(() => ({ calls: [] as Array<{ base: string; sides: Array<{ text: string }> }> }));
vi.mock("../services/noteMerge/compose.js", async (original) => {
  const real = await original<typeof import("../services/noteMerge/compose.js")>();
  return { ...real, composeWithWhole: (...args: Parameters<typeof real.composeWithWhole>) => {
    composed.calls.push({ base: args[0], sides: [...args[1]] });
    return real.composeWithWhole(...args);
  } };
});

const LEAN_DIR = fileURLToPath(new URL("../../../../formal/lean", import.meta.url));
const NOTE_MERGE = fileURLToPath(new URL("../services/noteMerge", import.meta.url));
const REQUIRED = process.env.ONDEN_REQUIRE_LEAN === "1";
const HAVE_LEAN = existsSync(join(LEAN_DIR, ".lake/build/lib/lean/Onden/ParagraphMoves.olean")) && spawnSync("lake", ["--version"], { cwd: LEAN_DIR }).status === 0;
const RUNS = Number(process.env.LEAN_DIFF_RUNS) > 0 ? Number(process.env.LEAN_DIFF_RUNS) : 3000;

type Read = {
  doc: Doc; moved: Set<number>; drags: ReadonlyMap<number, Drag>; baseOf: Map<number, number>;
  rest: Array<{ bFrom: number; bTo: number; sFrom: number; sTo: number; inBase: number[] }>;
  sequence: number[]; sections: ReadonlyArray<{ from: number; to: number; level: number }>;
};
type Stretch = { bFrom: number; bTo: number; sFrom: number; sTo: number };
type Private = {
  readSide(base: Doc, doc: Doc, drags: readonly Drag[] | undefined): Read | null;
  stretchesBetween(pairs: ReadonlyArray<readonly [number, number]>, b: number, s: number): Stretch[];
  pairsToldApart(B: readonly Unit[], Y: readonly Unit[], stretches: readonly Stretch[]): Array<[number, number]>;
  cutOf(): (was: Unit, units: readonly Unit[]) => boolean;
  joined(lead: string, units: readonly Unit[], finalGap: string): string | null;
};

let own: Private;
let scratch = "";
beforeAll(async () => {
  // 放在套件資料夾裡，裸名稱的套件才找得到
  scratch = mkdtempSync(fileURLToPath(new URL("../../.lean-moved-", import.meta.url)));
  const source = readFileSync(join(NOTE_MERGE, "moved.ts"), "utf8")
    .replace(/from "\.\//g, `from "${NOTE_MERGE}/`)
    .replace(/from "\.\.\//g, `from "${join(NOTE_MERGE, "..")}/`);
  const file = join(scratch, "movedOwn.ts");
  writeFileSync(file, `${source}\nexport { readSide, stretchesBetween, pairsToldApart, cutOf, joined };\n`);
  own = (await import(/* @vite-ignore */ file)) as unknown as Private;
});
afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

// ───────── 造版本 ─────────

/** 第 n 個漢字串：每個用過的字不重複。 */
const words = (n: number) => String.fromCharCode(...Array.from({ length: 10 }, (_, k) => 0x4e00 + ((n * 10 + k) % 0x5000)));
/** `id`：底稿第幾段（新的是 -1）。 */
type Block = { text: string; id: number };
type Op = { kind: "move" | "edit" | "line" | "add" | "drop" | "join" | "split"; at: number; to: number; record: boolean; when: number; glue: number };
type Case = { base: string; sides: MergeSide[] };

const opArb: fc.Arbitrary<Op> = fc.record({
  kind: fc.oneof(
    { weight: 8, arbitrary: fc.constant("move" as const) },
    { weight: 4, arbitrary: fc.constant("edit" as const) },
    { weight: 3, arbitrary: fc.constant("line" as const) },
    { weight: 3, arbitrary: fc.constant("add" as const) },
    { weight: 2, arbitrary: fc.constant("drop" as const) },
    { weight: 3, arbitrary: fc.constant("join" as const) },
    { weight: 1, arbitrary: fc.constant("split" as const) },
  ),
  at: fc.nat(7),
  to: fc.nat(7),
  record: fc.boolean(),
  when: fc.integer({ min: 1, max: 1000 }),
  glue: fc.nat(2),
});

const textOf = (blocks: readonly Block[]) => blocks.map((b) => b.text).join("\n\n");
const levelOf = (text: string) => /^(#+) /.exec(text)?.[1]!.length ?? 0;

/** 一邊的版本，和它的拖動紀錄（照做出來的文字算位置，對不上的 `recordedMoves` 自己會丟）。 */
function versionOf(base: readonly Block[], ops: readonly Op[], side: number): MergeSide {
  let now = [...base];
  const drags: Array<{ ids: number[]; section: boolean; when: number }> = [];
  ops.forEach((op, k) => {
    const at = now.length ? op.at % now.length : 0;
    const fresh = words(100 + side * 20 + k);
    const here = now[at];
    if (!here) return;
    if (op.kind === "move") {
      const level = levelOf(here.text);
      let end = at + 1;
      if (level) while (end < now.length && !(levelOf(now[end]!.text) > 0 && levelOf(now[end]!.text) <= level)) end++;
      const cut = now.splice(at, end - at);
      now.splice(op.to % (now.length + 1), 0, ...cut);
      if (op.record && cut.every((b) => b.id >= 0)) drags.push({ ids: cut.map((b) => b.id), section: level > 0, when: op.when * 10 + side });
    } else if (op.kind === "edit") now[at] = { ...here, text: here.text + "甲乙丙"[side] };
    else if (op.kind === "line") now[at] = { ...here, text: levelOf(here.text) ? here.text : `${here.text}\n${"丁戊己"[side]}${fresh.slice(0, 3)}` };
    else if (op.kind === "add") now.splice(at + (op.to % 2), 0, { text: op.to % 4 === 3 ? `## ${fresh}` : fresh, id: -1 });
    else if (op.kind === "drop") now.splice(at, 1);
    else if (op.kind === "join" && now[at + 1]) now.splice(at, 2, { text: here.text + ["\n", "", " "][op.glue]! + now[at + 1]!.text, id: -1 });
    else if (op.kind === "split" && here.text.length > 5) now.splice(at, 1, { text: here.text.slice(0, 5), id: -1 }, { text: here.text.slice(5), id: -1 });
  });
  const baseText = textOf(base), text = textOf(now);
  const startIn = (blocks: readonly Block[], index: number) => textOf(blocks.slice(0, index)).length + (index ? 2 : 0);
  const moves: Drag[] = drags.flatMap((d) => {
    const from = base.findIndex((b) => b.id === d.ids[0]), at = now.findIndex((b) => b.id === d.ids[0]);
    if (from < 0 || at < 0) return [];
    const len = textOf(base.slice(from, from + d.ids.length)).length;
    return [{ from: startIn(base, from), len, at: startIn(now, at), kind: d.section ? "section" as const : "block" as const,
      movedAt: d.when, by: { wall: d.when, counter: 0, origin: `s${side}`, seq: 1 } }];
  });
  return { writer: { origin: `s${side}`, seq: 1 }, text: text === baseText ? baseText : text, moves };
}

const caseArb: fc.Arbitrary<Case> = fc
  .record({
    kinds: fc.array(fc.oneof({ weight: 5, arbitrary: fc.constant(0) }, { weight: 1, arbitrary: fc.integer({ min: 1, max: 2 }) }), { minLength: 3, maxLength: 7 }),
    sides: fc.array(fc.array(opArb, { minLength: 1, maxLength: 3 }), { minLength: 2, maxLength: 3 }),
    // 兩邊搬同一段：第二邊第一步照第一邊的
    twice: fc.boolean(),
  })
  .map(({ kinds, sides, twice }) => {
    const base = kinds.map((kind, i): Block => ({ text: kind ? `${"#".repeat(kind)} ${words(i)}` : words(i), id: i }));
    if (twice) sides[1] = [{ ...sides[0]![0]!, to: sides[1]![0]!.to, when: sides[1]![0]!.when, record: true }, ...sides[1]!.slice(1)];
    return { base: textOf(base), sides: sides.map((ops, k) => versionOf(base, ops, k)) };
  });

// ───────── 一組拆成模型的輸入 ─────────

type LeanSide = { key: string; count: number; moves: number[][]; pairs: number[][]; time: number[][]; level: number[]; sections: number[][]; follows: number[][]; cut: number[] };
type LeanCase = { base: string[]; sides: LeanSide[] };
type Join = { base: string[]; held: string[]; others: Array<{ moved: number[]; seq: number[] }>; units: string[] };
type ImplRead = { baseOf: number[][]; rest: Array<{ inBase: number[]; side: number[] }>; moved: number[]; sequence: number[] };
type LeanResult = { reads: ImplRead[]; order: number[] | null; viaKeys: number[] | null; laid: Array<number[] | null> | null };

const keys = (units: readonly Unit[]) => units.map((u) => u.key);
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** 實作在這一邊用到的判斷，和它讀出來的樣子。 */
function sideInput(base: Doc, doc: Doc, drags: readonly Drag[] | undefined, key: string): { lean: LeanSide; read: ImplRead; docKeys: string[] } | null {
  const B = base.units, S = doc.units;
  const read = own.readSide(base, doc, drags);
  if (!read) return null;
  const recorded = recordedMoves(base, doc, drags);
  const moves = recorded?.moves ?? movedParagraphs(B, S);
  const restB = range(B.length).filter((i) => !moves.some(([m]) => m === i)).map((i) => B[i]!);
  const restS = range(S.length).filter((j) => !moves.some(([, m]) => m === j)).map((j) => S[j]!);
  const kept = keptPairs(restB, restS)!;
  const pairs = [...kept, ...own.pairsToldApart(restB, restS, own.stretchesBetween(kept, restB.length, restS.length))].sort((a, b) => a[0] - b[0]);
  const isCut = own.cutOf();
  const rest = read.rest.map((r) => ({ inBase: r.inBase, side: range(r.sTo - r.sFrom).map((k) => r.sFrom + k).filter((j) => !read.baseOf.has(j)) }));
  const lean: LeanSide = {
    key, count: S.length,
    moves: moves.map((m) => [...m]),
    pairs: pairs.map((p) => [...p]),
    time: [...read.drags].map(([i, d]) => [i, d.movedAt!]),
    level: S.map(headingLevel),
    sections: read.sections.map((s) => [s.from, s.to, s.level]),
    follows: [...read.baseOf].filter(([j, i]) => S[j]!.key === B[i]!.key || sameByLines(B[i]!, S[j]!)).map(([j, i]) => [i, j]),
    cut: rest.filter((r) => r.inBase.length === 1 && r.side.length > 0 && isCut(B[r.inBase[0]!]!, r.side.map((j) => S[j]!))).map((r) => r.inBase[0]!),
  };
  return {
    lean, docKeys: keys(S),
    read: { baseOf: [...read.baseOf], rest, moved: [...read.moved], sequence: read.sequence },
  };
}

/** 一組：照 `composeMoved` 的前三步（讀各邊、拆併段、重讀），交出模型要的輸入和實作每一步的答案。 */
function prepare(c: Case) {
  const changed = c.sides.filter((s, i) => s.text !== c.base && c.sides.findIndex((o) => o.text === s.text) === i);
  if (changed.length < 2) return null;
  const base = splitUnits(c.base);
  const fixed = [...changed].sort((a, b) => (a.text < b.text ? -1 : 1));
  const written = fixed.map((s) => splitUnits(s.text)), first = written.map((d, k) => own.readSide(base, d, fixed[k]!.moves));
  if (first.some((r) => !r)) return null;
  const { units } = moveBeatsJoin(base, written, first as Read[]);
  const joins = written.map((d, k): Join & { want: string[] } => ({
    base: keys(base.units), held: keys(d.units), units: keys(d.units),
    others: (first as Read[]).filter((r, o) => o !== k && r.moved.size > 0).map((r) => ({ moved: [...r.moved], seq: r.sequence })),
    want: keys(units[k]!),
  }));
  const ending = (d: Doc) => d.units.at(-1)?.gap ?? d.lead;
  const sides = written.map((d, k) => {
    if (units[k]!.length === d.units.length) return sideInput(base, d, fixed[k]!.moves, fixed[k]!.text);
    const text = own.joined(d.lead, units[k]!, ending(d));
    if (text === null) return null;
    const undone = splitUnits(text);
    return sideInput(base, undone, recordsFor(fixed[k]!.moves, d, units[k]!, undone), fixed[k]!.text);
  });
  if (sides.some((s) => !s)) return null;
  return { c, changed, fixed, base, joins, sides: sides as Array<NonNullable<(typeof sides)[number]>> };
}

function runLean(cases: LeanCase[], joins: Join[]): { results: LeanResult[]; joins: string[][][] } {
  const dir = mkdtempSync(join(tmpdir(), "onden-moved-"));
  try {
    const file = join(dir, "cases.json");
    writeFileSync(file, JSON.stringify({ cases, joins }));
    const run = spawnSync("lake", ["env", "lean", "--run", "Onden/MovesRun.lean", file], { cwd: LEAN_DIR, encoding: "utf8", maxBuffer: 1 << 28 });
    if (run.status !== 0) throw new Error(`MovesRun.lean: ${run.error?.message ?? run.stderr}${run.stdout.slice(0, 500)}`);
    return JSON.parse(run.stdout) as ReturnType<typeof runLean>;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 逐組比；交出各種情形走到幾次。 */
function compare(cases: Case[], replay: string) {
  const tally = { 重排後合併: 0, 排不出順序: 0, 某一邊合不起來: 0, 沒有人搬: 0, 配不起來不比: 0, 併段拆回: 0, 有紀錄的搬移: 0, 猜的搬移: 0, 兩邊搬同一段: 0, 讓出去又加回來或不同處: 0, 整節跟著走: 0, 有沒配到的塊: 0 };
  const inputs: Array<NonNullable<ReturnType<typeof prepare>> & { where: () => string }> = [];
  cases.forEach((c, i) => {
    const p = prepare(c);
    if (p) inputs.push({ ...p, where: () => `${replay}，第 ${i} 組 ${JSON.stringify(c)}` });
    else tally.配不起來不比++;
  });
  const lean = runLean(
    // 模型收到的先後倒過來：它自己照文字排
    inputs.map((p): LeanCase => ({ base: keys(p.base.units), sides: p.sides.map((s) => s.lean).reverse() })),
    inputs.flatMap((p) => p.joins.map(({ want: _want, ...j }) => j)),
  );
  let joined = 0;
  inputs.forEach((p, n) => {
    const where = p.where;
    for (const j of p.joins) {
      expect(lean.joins[joined++]!.flat(), `併段拆法不同\n${where()}`).toEqual(j.want);
      if (j.want.length !== j.held.length) tally.併段拆回++;
    }
    const model = lean.results[n]!;
    // 實作的 `baseOf` 是 Map，先後不算數
    const bySide = (r: ImplRead) => ({ ...r, baseOf: [...r.baseOf].sort((a, b) => a[0]! - b[0]!) });
    expect(model.reads.map(bySide), `讀一邊的結果不同\n${where()}`).toEqual(p.sides.map((s) => bySide(s.read)));
    expect(model.viaKeys, `照文字排出的順序不同\n${where()}`).toEqual(model.order);
    composed.calls = [];
    composeMoved(p.c.base, p.c.sides);
    const movers = p.sides.flatMap((s) => s.read.moved);
    if (!movers.length) {
      expect(composed.calls, `沒有人搬卻合了\n${where()}`).toEqual([]);
      tally.沒有人搬++;
      return;
    }
    if (p.sides.some((s) => s.lean.time.length)) tally.有紀錄的搬移++;
    if (p.sides.some((s) => s.read.moved.length && !s.lean.time.length)) tally.猜的搬移++;
    if (new Set(movers).size < movers.length) tally.兩邊搬同一段++;
    if (p.sides.some((s) => s.read.rest.length)) tally.有沒配到的塊++;
    const laid = model.laid;
    if (!model.order || !laid || laid.some((l) => l === null)) {
      expect(composed.calls, `模型合不起來、實作合了\n${where()}`).toEqual([]);
      tally[model.order ? "某一邊合不起來" : "排不出順序"]++;
      return;
    }
    expect(composed.calls.length, `模型合得起來、實作沒合\n${where()}\n${JSON.stringify(model)}`).toBeGreaterThan(0);
    const got = composed.calls[0]!;
    expect(keys(splitUnits(got.base).units), `重排的底稿不同\n${where()}`).toEqual(model.order.map((i) => p.base.units[i]!.key));
    const want = p.changed.map((s) => {
      const k = p.fixed.indexOf(s);
      return laid[k]!.map((j) => p.sides[k]!.docKeys[j]!);
    });
    expect(got.sides.map((s) => keys(splitUnits(s.text).units)), `重排的各邊不同\n${where()}`).toEqual(want);
    tally.重排後合併++;
    if (p.sides.some((s, k) => s.read.moved.some((i) => p.sides.some((o, m) => m !== k && o.read.moved.includes(i))))) tally.讓出去又加回來或不同處++;
    if (p.sides.some((s) => s.lean.sections.length)) tally.整節跟著走++;
  });
  return { tally, compared: inputs.length };
}

const words3 = [0, 1, 2].map((n) => words(n));
/** 三邊：兩邊有紀錄地搬同一段（晚的那次贏），一邊併段撞上搬移。隨機組不是每顆種子都造得出來。 */
const FIXED: Case[] = (() => {
  const [a, b, c] = words3 as [string, string, string];
  const base = [a, b, c].join("\n\n");
  const drag = (from: number, at: number, len: number, movedAt: number, origin: string): Drag =>
    ({ from, len, at, kind: "block", movedAt, by: { wall: movedAt, counter: 0, origin, seq: 1 } });
  const at = (i: number) => i * (a.length + 2);
  return [
    { base, sides: [
      { writer: { origin: "x", seq: 1 }, text: [b, c, a].join("\n\n"), moves: [drag(at(0), at(2), a.length, 1, "x")] },
      { writer: { origin: "y", seq: 1 }, text: [b, a, c].join("\n\n"), moves: [drag(at(0), at(1), a.length, 2, "y")] },
    ] },
    { base, sides: [
      { writer: { origin: "x", seq: 1 }, text: [a, c, b].join("\n\n") },
      { writer: { origin: "y", seq: 1 }, text: [`${a}\n${b}`, c].join("\n\n") },
    ] },
  ];
})();

describe.skipIf(!HAVE_LEAN && !REQUIRED)("搬動段落：Lean 模型與實作對拍", () => {
  it("兩邊搬同一段、併段撞上搬移：兩邊同答案", { timeout: 300_000 }, () => {
    expect(HAVE_LEAN, "ONDEN_REQUIRE_LEAN=1 但沒有 lake 或模型還沒建（在 formal/lean 跑 lake build）").toBe(true);
    const { tally } = compare(FIXED, "固定例子");
    expect(tally.重排後合併).toBe(2);
    expect(tally.併段拆回).toBe(1);
    expect(tally.兩邊搬同一段).toBeGreaterThan(0);
  });

  it("隨機的底稿與版本：併段拆法、讀各邊、順序、重排後的各邊都和實作一樣", { timeout: 600_000 }, () => {
    expect(HAVE_LEAN, "ONDEN_REQUIRE_LEAN=1 但沒有 lake 或模型還沒建（在 formal/lean 跑 lake build）").toBe(true);
    const seed = Number(process.env.PROPS_SEED) || PROPS_SEED;
    const { tally, compared } = compare(fc.sample(caseArb, { seed, numRuns: RUNS }), `PROPS_SEED=${seed} npm run test:lean`);
    console.log(`搬動段落對拍：PROPS_SEED=${seed}，${RUNS} 組、比了 ${compared} 組，沒有不同；${JSON.stringify(tally)}`);
    // 產生器跑偏了（某一種情形走不到）就失敗
    for (const [kind, n] of Object.entries(tally)) expect(n, kind).toBeGreaterThan(0);
  });
});
