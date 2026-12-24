// 比對、把不同的歷史縮到最小、寫出修它需要的東西。只認 Engine（engines.ts），不認任何一個實作。
import { isDeepStrictEqual } from "node:util";
import { applyBodyEditOps, type BodyEditOp } from "../../../../../../packages/backend/src/spine/bodyEditOps.js";
import { versionsUpTo, fitOps, type History, type Written } from "../../../../../../packages/backend/src/test/helpers/replayHistories.js";
import { plainFugue, textAt, type Engine } from "./engines.js";

export type Outcome = { engine: Engine; text: string | null; error?: string };

export function runAll(h: History, engines: readonly Engine[]): Outcome[] {
  return engines.map((engine) => {
    try {
      return { engine, text: engine.text(h) };
    } catch (error) {
      return { engine, text: null, error: error instanceof Error ? error.message : String(error) };
    }
  });
}

export const differs = (outcomes: readonly Outcome[]): boolean => outcomes.some((o) => o.text === null || o.text !== outcomes[0]!.text);

/** 第 3.6 節的四種可能：看起來像哪一種（只是提示，要自己確認）。 */
export function looksLike(h: History, outcomes: readonly Outcome[]): string {
  const official = outcomes.filter((o) => !o.engine.ours);
  const ours = outcomes.filter((o) => o.engine.ours);
  const linear = h.edits.every((e, i) => e.parents.length === 1 && e.parents[0] === (i === 0 ? h.base.key : h.edits[i - 1]!.key));
  if (linear && official.some((o) => o.text !== (h.edits.at(-1)?.after ?? h.base.text)))
    return "(b) 轉接層餵錯：這段歷史沒有任何並行，逐筆套用就有答案，官方實作卻不是這個答案（父版本或位置給錯）";
  if (official.every((o) => o.text !== null && o.text === official[0]!.text)) {
    const fugue = runAll(h, [plainFugue])[0]!.text;
    if (fugue !== official[0]!.text && ours.some((o) => o.text === fugue))
      return "(a) 已知差別：我們的引擎給的是原樣參考實作（Fugue 版右原點）的答案，定案的是 FugueMax（官方兩份的答案）";
    return "(d) 引擎的錯：兩份官方實作彼此相同，我們的引擎不同";
  }
  const [max, dts] = official;
  if (ours.every((o) => o.text === max!.text)) return "(c) diamond-types 同一點插入的先後規則和我們不同：只有它不一樣";
  if (ours.every((o) => o.text === dts!.text)) return "(b) 轉接層或 FugueMax 換行餵錯：只有參考實作不一樣";
  return "(d) 引擎的錯，或 (b)：三份彼此都不同";
}

/** 一段歷史改過之後，讓每一筆的位置重新合得上它父版本的文字；沒有東西可做的修改拿掉，孩子接到它的父版本。 */
function refit(h: History): History {
  const edits: Written[] = [];
  const byKey = new Map<string, Written>();
  const replacedBy = new Map<string, string[]>();
  /** 父版本清單：拿掉已移除的、重複的、以及是別的父版本祖先的。 */
  const frontier = (parents: readonly string[]): string[] => {
    const all = [...new Set(parents.flatMap((p) => replacedBy.get(p) ?? [p]))];
    const below = new Set(all.flatMap((p) => (byKey.has(p) ? byKey.get(p)!.parents.flatMap((q) => versionsUpTo(edits, [q]).map((e) => e.key)) : [])));
    const real = all.filter((p) => byKey.has(p) && !below.has(p));
    return real.length > 0 ? real : [h.base.key];
  };
  for (const edit of h.edits) {
    const parents = frontier(edit.parents);
    const known = versionsUpTo(edits, parents);
    const before = known.length === 0 ? h.base.text : parents.length === 1 ? byKey.get(parents[0]!)!.after : textAt(h.base, known);
    const ops = fitOps(before, edit.ops);
    if (ops.length === 0) {
      replacedBy.set(edit.key, parents);
      continue;
    }
    const kept: Written = { key: edit.key, parents, ops, before, after: applyBodyEditOps(before, ops)! };
    edits.push(kept);
    byKey.set(kept.key, kept);
  }
  return { ...h, edits };
}

/** 比原來小一點的候選，大刀在前。 */
function* smaller(h: History): Generator<History> {
  const withEdits = (edits: Written[]) => ({ ...h, edits });
  const removed = (edits: Written[], from: number, count: number) =>
    // 移掉的修改先留著當「沒有東西可做」，refit 才知道孩子該接到哪裡。
    withEdits(edits.map((e, i) => (i >= from && i < from + count ? { ...e, ops: [] } : e)));
  for (let size = h.edits.length >> 1; size >= 1; size >>= 1) for (let from = 0; from < h.edits.length; from += size) yield removed(h.edits, from, size);
  const changed = (i: number, ops: BodyEditOp[]) => withEdits(h.edits.map((e, j) => (j === i ? { ...e, ops } : e)));
  for (const [i, e] of h.edits.entries()) {
    for (const [k, [pos, del, ins]] of e.ops.entries()) {
      const op = (next: BodyEditOp) => changed(i, e.ops.map((o, j) => (j === k ? next : o)));
      if (e.ops.length > 1) yield changed(i, e.ops.filter((_, j) => j !== k));
      const chars = [...ins];
      for (const keep of [0, 1, chars.length >> 1, chars.length - 1]) if (keep >= 0 && keep < chars.length) yield op([pos, del, chars.slice(0, keep).join("")]);
      for (const n of [0, 1, del >> 1, del - 1]) if (n >= 0 && n < del) yield op([pos, n, ins]);
      for (const p of [0, pos >> 1, pos - 1]) if (p >= 0 && p < pos) yield op([p, del, ins]);
    }
  }
  const text = [...h.base.text];
  for (let size = text.length; size >= 1; size >>= 1) for (let from = 0; from < text.length; from += size) yield { ...h, base: { ...h.base, text: [...text.slice(0, from), ...text.slice(from + size)].join("") } };
}

const weight = (h: History) => h.edits.length * 1000 + h.base.text.length + h.edits.reduce((n, e) => n + e.ops.reduce((m, [pos, del, ins]) => m + 10 + pos + del + ins.length, 0), 0);

/** 哪幾份做不出來。縮小時要和原本一樣，才不會從「文字不同」跑到另一個「當掉」的原因。 */
const failed = (outcomes: readonly Outcome[]) => outcomes.map((o) => o.text === null).join();

/** 同一種「有不同」的最小歷史（貪心；最多 `milliseconds`）。 */
export function shrink(h: History, engines: readonly Engine[], milliseconds = 60_000): History {
  const until = Date.now() + milliseconds;
  let best = h;
  const kind = failed(runAll(h, engines));
  for (let again = true; again && Date.now() < until; ) {
    again = false;
    for (const candidate of smaller(best)) {
      if (Date.now() >= until) break;
      let next: History;
      try {
        next = refit(candidate);
      } catch {
        continue; // 參考實作算不出這個候選的父版本文字：換下一個
      }
      if (weight(next) >= weight(best) || isDeepStrictEqual(next, best)) continue;
      const outcomes = runAll(next, engines);
      if (!differs(outcomes) || failed(outcomes) !== kind) continue;
      best = next;
      again = true;
      break;
    }
  }
  return best;
}

export const printed = (h: History): string =>
  [`base ${h.base.key} ${JSON.stringify(h.base.text)}`, ...h.edits.map((e) => `${e.key}  parents=${e.parents.join(",")}  ops=${JSON.stringify(e.ops)}  (${JSON.stringify(e.before)} → ${JSON.stringify(e.after)})`)].join("\n  ");

/** 紅燈時印的全部：種子、重放指令、像哪一種、縮小後的歷史、每一份的文字。 */
export function report(seed: number, h: History, engines: readonly Engine[]): string {
  const small = shrink(h, engines);
  const outcomes = runAll(small, engines);
  return [
    `實作之間的文字不同。種子 ${seed}`,
    `重放：cd docs/research/eg-walker-bench/bench && PROPS_SEED=${seed} PRODUCT_N=1 npm run test:compare`,
    `看起來像（第 3.6 節）：${looksLike(small, outcomes)}`,
    `縮小後的歷史（${small.edits.length} 筆修改，原本 ${h.edits.length} 筆）：\n  ${printed(small)}`,
    "各實作的文字：",
    ...outcomes.map((o) => `  ${o.engine.name}: ${o.text === null ? `做不出來（${o.error}）` : JSON.stringify(o.text)}`),
  ].join("\n");
}
