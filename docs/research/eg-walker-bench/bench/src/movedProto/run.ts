// 跑 4.2 原型的審查例子、隨機測試與時間量測。要一份有段落合併的原始碼（分支 fix/merge-hides-no-edit），在 repo 根目錄：
//   git fetch origin fix/merge-hides-no-edit
//   git worktree add --detach /tmp/wtfix cdcc27e5a   # 之後在裡面 npm ci，再 npm run build -w @onden/markdown -w @onden/contract
//   cd docs/research/eg-walker-bench/bench && BACKEND=/tmp/wtfix/packages/backend/src npx tsx src/movedProto/run.ts 7310001,5150101,8080801 20000
// 第一個參數是種子（可多個，逗號分開），第二個是每個種子的組數。
import { makeRng } from "../prng.js";
import { composeMoved, joinUnits, mergeBody, mergeVersions, splitUnits, type Merge, type Side, type Unit } from "./proto.js";

const sidesOf = (x: string, y: string): Side[] => [{ writer: { origin: "x", seq: 1 }, text: x }, { writer: { origin: "y", seq: 1 }, text: y }];
const show = (r: { answer: Merge; path: string; refused: string | null }) =>
  `${r.path}${r.refused ? `(refused: ${r.refused})` : ""} ${r.answer.clean ? "merged" : "CONFLICT"} ${JSON.stringify(r.answer.merged)}`;

// ── 審查的例子 ──
const [甲, 乙, 丙, 丁] = ["甲段講天氣很好。", "乙段說午餐吃麵。", "丙段記下週要考試。", "丁段寫回家作業。"];
const doc = (...p: string[]) => p.join("\n\n");
const cases: Array<[string, string, string, string]> = [
  ["搬乙、併甲乙", doc(甲, 乙, 丙, 丁), doc(甲, 丙, 丁, 乙), doc(`${甲}\n${乙}`, 丙, 丁)],
  ["兩邊把同一段搬到不同地方", doc(甲, 乙, 丙), doc(乙, 甲, 丙), doc(甲, 丙, 乙)],
  ["併段、另一邊搬走（4.2 第 7 例）", doc(甲, 乙, 丙), doc(乙, 丙, 甲), `${甲}\n${乙}\n\n${丙}`],
];
for (const [name, base, x, y] of cases) {
  console.log(`## ${name}`);
  console.log("  逐行合併（main 今天）:", show({ answer: mergeBody(base, x, y), path: "lines", refused: null }));
  console.log("  加出口檢查:          ", show(mergeVersions(base, sidesOf(x, y))));
}

// ── 拖整節、別台在節尾加新段：第一張和逐行合併比 ──
console.log("## 拖整節到最後，另一台在那一節尾端加一段");
for (let n = 1; n <= 6; n++) {
  const body = Array.from({ length: n }, (_, i) => `第${i + 1}段內容${"甲乙丙丁戊己"[i]}。`);
  const two = ["# 二", ...body], three = ["# 三", "三之一。", "三之二。"];
  const base = doc("# 一", ...two, ...three), x = doc("# 一", ...three, ...two), y = doc("# 一", ...two, "新加的一段。", ...three);
  for (const [order, a, b] of [["X 先", x, y], ["Y 先", y, x]] as const) {
    const lines = mergeBody(base, a, b), r = mergeVersions(base, sidesOf(a, b));
    const where = (m: Merge) => { const t = m.merged.split(/\n+/); const at = t.indexOf("新加的一段。"); return at < 0 ? "不見" : `跟在「${t[at - 1]}」後`; };
    console.log(`  n=${n} ${order}: 第一張 ${r.path} ${r.answer.clean ? "merged" : "CONFLICT"} ${where(r.answer)}｜逐行 ${lines.clean ? "merged" : "CONFLICT"} ${where(lines)}｜相同 ${r.answer.merged === lines.merged && r.answer.clean === lines.clean}`);
  }
}

// ── 隨機 ──
// 每個詞帶一個流水號，所以「哪個詞是誰打的、刪的、搬的」只看三份原文就知道；判斷不用 proto.ts 的任何檢查。
// daily：X 搬一次；Y 改字、加段、刪段 1–2 次。messy：X 搬 1–2 次（一半另外改字）；Y 做 1–3 次（含併、切、換詞），三成也搬一次。
// shared：七成段落共用同一句開頭與結尾。
const WORDS = "天氣午餐考試作業晚上收尾程式筆記圖書館咖啡公車宿舍報告實驗週末電影球場雨傘";
const TOKEN = new RegExp(`[${WORDS}改]{1,2}\\d+號`, "g");
const seeds = (process.argv[2] ?? "7310001").split(",").map(Number), each = Number(process.argv[3] ?? 2000);

const tokens = (s: string): string[] => s.match(TOKEN) ?? [];
type Problem = "打的字不見" | "刪掉或改掉的又出現" | "同一個詞兩次" | "搬動不見" | "切開的段落拆散";
/** 「已合併」的答案藏掉了什麼。 */
function hidden(base: string, x: string, y: string, out: string): Problem[] {
  const found = new Set<Problem>();
  const [b, xs, ys, m] = [base, x, y, out].map(tokens) as [string[], string[], string[], string[]];
  const [inB, inX, inY, inM] = [b, xs, ys, m].map((t) => new Set(t)) as [Set<string>, Set<string>, Set<string>, Set<string>];
  if ([...inX, ...inY].some((t) => !inB.has(t) && !inM.has(t))) found.add("打的字不見");
  if (b.some((t) => (!inX.has(t) || !inY.has(t)) && inM.has(t))) found.add("刪掉或改掉的又出現");
  if (m.length !== inM.size) found.add("同一個詞兩次");
  const blockOf = new Map(splitUnits(base).units.flatMap((u, i) => tokens(u.text).map((t) => [t, i] as const)));
  const at = new Map(m.map((t, i) => [t, i]));
  for (const side of [xs, ys]) {
    const sideAt = new Map(side.map((t, i) => [t, i]));
    const c = b.filter((t) => sideAt.has(t) && at.has(t));
    if (c.some((u, i) => c.slice(i + 1).some((v) => blockOf.get(u) !== blockOf.get(v) && sideAt.get(u)! > sideAt.get(v)! && at.get(u)! < at.get(v)!))) found.add("搬動不見");
    // 這一邊把同一底稿段切成兩段、兩半還連著：答案裡中間不能夾著別的底稿段，先後不能顛倒
    const paragraphOf = new Map(splitUnits(side === xs ? x : y).units.flatMap((u, i) => tokens(u.text).map((t) => [t, i] as const)));
    for (let i = 1; i < side.length; i++) {
      const [u, v] = [side[i - 1]!, side[i]!];
      if (!at.has(u) || !at.has(v) || blockOf.get(u) === undefined || blockOf.get(u) !== blockOf.get(v) || paragraphOf.get(u) === paragraphOf.get(v)) continue;
      const between = m.slice(at.get(u)! + 1, at.get(v)!);
      if (at.get(v)! < at.get(u)! || between.some((t) => blockOf.has(t) && blockOf.get(t) !== blockOf.get(u))) found.add("切開的段落拆散");
    }
  }
  return [...found];
}

const PROFILES = [["daily", false], ["daily", true], ["messy", false], ["messy", true]] as const;
for (const [kind, shared] of PROFILES) {
  const total = new Map<string, number>();
  const bump = (k: string) => total.set(k, (total.get(k) ?? 0) + 1);
  for (const seed of seeds) {
    const rng = makeRng(seed), rnd = rng.next, int = rng.int;
    let serial = 0;
    const word = () => `${WORDS[int(WORDS.length)]}${WORDS[int(WORDS.length)]}${serial++}號`;
    const mark = () => `改${serial++}號`;
    const sentence = () => (shared && rnd() < 0.7 ? `今天下午記得${word()}，${word()}之後再回家看看。` : `${word()}，${word()}。`);
    const block = () => [
      () => sentence(), () => sentence(), () => `- ${sentence()}`, () => `${1 + int(9)}. ${sentence()}`, () => `| ${word()} | ${word()} |\n| --- | --- |\n| ${word()} | ${word()} |`,
      () => `> ${sentence()}\n> ${sentence()}`, () => `\`\`\`\n${word()}\n\n${word()}\n\`\`\``, () => `## ${word()}`,
    ][int(8)]!();
    /** 在某個詞前面打字，或把一個詞換掉。 */
    const edit = (s: string, swap: boolean) => {
      const all = tokens(s), t = all[int(all.length)]!;
      return s.replace(t, swap ? mark() : `${mark()}${t}`);
    };
    const moveOne = (p: string[]) => { const [m] = p.splice(int(p.length), 1); p.splice(int(p.length + 1), 0, m!); };
    for (let c = 0; c < each; c++) {
      const base = Array.from({ length: 3 + int(5) }, block);
      const x = [...base], y = [...base];
      moveOne(x);
      if (kind === "messy") {
        if (rnd() < 0.3) moveOne(x);
        if (rnd() < 0.5) { const i = int(x.length); x[i] = edit(x[i]!, false); }
      }
      for (let k = 1 + int(kind === "daily" ? 2 : 3); k > 0 && y.length; k--) {
        const i = int(y.length), op = int(kind === "daily" ? 3 : 6);
        if (op === 0) y[i] = edit(y[i]!, false);
        else if (op === 1) y.splice(i, 1);
        else if (op === 2) y.splice(int(y.length + 1), 0, block());
        else if (op === 3 && i + 1 < y.length) y.splice(i, 2, `${y[i]}\n${y[i + 1]}`);
        else if (op === 4) { // 切開一般段落（逗號處，逗號拿掉）
          const cut = y[i]!.indexOf("，");
          if (cut > 0 && !/^[-|>`#]|^\d+\. /.test(y[i]!) && !y[i]!.includes("\n")) y.splice(i, 1, y[i]!.slice(0, cut), y[i]!.slice(cut + 1));
          else y.splice(i, 1, y[i]!, sentence());
        } else y[i] = edit(y[i]!, true);
      }
      if (kind === "messy" && y.length && rnd() < 0.3) moveOne(y);
      const text = (p: readonly string[]) => splitUnits(p.join("\n\n")).units;
      const written = (u: readonly Unit[]) => joinUnits("", u, "");
      const [b, xs, ys] = [written(text(base)), written(text(x)), written(text(y))];
      if (xs === b || ys === b || xs === ys) continue;
      for (const pair of [sidesOf(xs, ys), sidesOf(xs, ys).reverse()]) {
        const [a, o] = [pair[0]!.text, pair[1]!.text];
        const r = mergeVersions(b, pair), lines = mergeBody(b, a, o);
        bump("答案");
        const judge = (m: Merge, who: string) => {
          if (!m.clean) return bump(`${who}：衝突`);
          const p = hidden(b, a, o, m.merged);
          if (p.length) bump(`${who}：藏掉`);
          for (const one of p) bump(`${who}：藏掉（${one}）`);
        };
        judge(r.answer, "原型");
        judge(lines, "main 今天");
        if (r.answer.clean && hidden(b, a, o, r.answer.merged).length) {
          bump(`原型藏掉走 ${r.path}`);
          if (process.env.SHOW && (total.get(`原型藏掉走 ${r.path}`) ?? 0) <= Number(process.env.SHOW)) console.log(JSON.stringify({ kind, shared, path: r.path, why: hidden(b, a, o, r.answer.merged), base: b, x: a, y: o, merged: r.answer.merged }));
        }
        // 多問：逐行合併本來就答對，最後的答案卻要人選
        if (!r.answer.clean && lines.clean && !hidden(b, a, o, lines.merged).length) {
          bump("原型：多問"); bump(`原型多問走 ${r.path}`);
          if ((total.get(`原型多問走 ${r.path}`) ?? 0) <= Number(process.env.SHOW_ASK ?? 0)) console.log(JSON.stringify({ kind, shared, path: r.path, why: ["多問", r.refused], base: b, x: a, y: o, merged: lines.merged }));
        }
      }
      const [p, q] = [composeMoved(b, sidesOf(xs, ys)), composeMoved(b, sidesOf(xs, ys).reverse())];
      if (p && q && p.clean && q.clean && p.merged !== q.merged) bump("搬動路徑：對調兩邊結果不同");
      if (c % 50 === 0) {
        const [now, perf] = [Date.now, performance.now.bind(performance)];
        const calm = mergeVersions(b, sidesOf(xs, ys));
        let t = 0;
        Date.now = () => (t += 3_600_000); performance.now = () => (t += 3_600_000);
        const rushed = mergeVersions(b, sidesOf(xs, ys));
        Date.now = now; performance.now = perf;
        if (calm.answer.merged !== rushed.answer.merged || calm.answer.clean !== rushed.answer.clean || calm.path !== rushed.path) bump("時鐘調快後不同");
      }
    }
  }
  const n = total.get("答案")!;
  console.log(`## ${kind}${shared ? "、相似" : ""}：種子 ${seeds.join("、")}，每個 ${each} 組，${n} 個答案（每 1,000 個）`);
  for (const [k, v] of [...total].sort()) console.log(`  ${k}: ${v}（${(v * 1000 / n).toFixed(1)}）`);
}

// ── 800 段的時間 ──
{
  const para = (i: number) => `第${i}段：今天下午記得第${i * 7}項事情，做完再回家看看。`;
  const base = Array.from({ length: 800 }, (_, i) => para(i));
  const moved = [...base.slice(1), base[0]!];
  const rows: Array<[string, string[], string[]]> = [
    ["一邊搬一段、另一邊改一段", moved, base.map((p, i) => (i === 400 ? `${p}改` : p))],
    ["一邊搬一段、另一邊每段加一字", moved, base.map((p) => `${p}改`)],
    ["兩邊都改每一段", base.map((p) => `${p}我`), base.map((p) => `${p}你`)],
  ];
  // 剛好在上限內最費時的一種
  const short = base.slice(0, 498);
  rows.push(["498 段、另一邊每段加一字（剛好在上限內）", [...short.slice(1), short[0]!], short.map((p) => `${p}改`)]);
  console.log("## 800 段與上限");
  for (const [name, x, y] of rows) {
    const t = performance.now();
    const r = mergeVersions(base.slice(0, x.length).join("\n\n"), sidesOf(x.join("\n\n"), y.join("\n\n")));
    console.log(`  ${name}: ${((performance.now() - t) / 1000).toFixed(2)} 秒，${r.path} ${r.answer.clean ? "已合併" : "衝突"}`);
  }
}
