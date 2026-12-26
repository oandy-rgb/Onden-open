// 提案 4.2 的原型（第一張搬動 PR 與「退回逐行合併的出口檢查」）。不是產品程式，也不在 CI 裡跑：它讀的是另一條分支上的
// 段落合併（PR #3306），所以用 BACKEND 指到那份原始碼，跑法見 run.ts 開頭。型別在這裡只寫用得到的部分。
import { pathToFileURL } from "node:url";

export type Unit = { text: string; gap: string; kind: string; key: string };
export type Doc = { lead: string; units: Unit[] };
export type Merge = { merged: string; clean: boolean; conflicts: Array<{ base: string; incoming: string; current: string; before: string; after: string }> };
export type Side = { writer: { origin: string; seq: number }; text: string };
export type Path = "compose" | "moved" | "lines";

const src = process.env.BACKEND;
if (!src) throw new Error("set BACKEND to a packages/backend/src that has services/noteMerge of PR #3306");
const load = (p: string) => import(pathToFileURL(`${src}/${p}`).href);
export const { splitUnits, joinUnits } = await load("services/eventLog/bodyMergeMoves.ts") as {
  splitUnits(text: string): Doc; joinUnits(lead: string, units: readonly Unit[], finalGap: string): string;
};
const { dice } = await load("services/eventLog/bodyMergeMoves.ts") as { dice(a: Unit, b: Unit): number };
export const { mergeBody } = await load("services/eventLog/bodyMergeMoves.ts") as { mergeBody(base: string, incoming: string, current: string): Merge };
const { composeParagraphs } = await load("services/noteMerge/compose.ts") as { composeParagraphs(base: string, sides: readonly Side[]): Merge | null };
const { breaksTheTexts } = await load("services/noteMerge/check.ts") as {
  breaksTheTexts(base: readonly Unit[], sides: ReadonlyArray<readonly Unit[]>, merged: readonly Unit[], offered: readonly Unit[] | null): boolean;
};

const SAME_MOVED = 0.65;
const tally = (xs: Iterable<string>) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m; };
const counts = (units: readonly Unit[]) => tally(units.map((u) => u.key));
const words = (units: readonly Unit[]) => tally(units.flatMap((u) => u.key.match(/[\p{L}\p{N}]+|\p{S}/gu) ?? []));
const bigrams = (s: string) => tally(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
// ── 「認得出是同一段」與「整段刪掉」（定義只在這裡；產品裡用 PR #3306 定的那一個，不另立常數） ──────────────

/** kind 相同而且 dice ≥ 0.65。 */
export const alike = (a: Unit, b: Unit): boolean => a.kind === b.kind && dice(a, b) >= SAME_MOVED;
/** `v` 是改過的 `u`：認得出是同一段，或 `u` 的一半以上還在裡面（改掉一大半、前面加了一截）。 */
const editedFrom = (u: Unit, v: Unit): boolean => alike(u, v) || (u.kind === v.kind && holds(v, u));
/** 有字母的詞：清單號、表格與引言的符號不算。 */
const named = (u: Unit) => u.key.match(/[\p{L}\p{N}]*\p{L}[\p{L}\p{N}]*/gu) ?? [];
/** 整段刪掉：那一邊沒有認得出是它的段落，而且底稿裡只有這一段有的詞一個都不剩。和別段共用的詞不算：它們留著是因為別段還在。 */
export function goneIn(base: readonly Unit[], side: readonly Unit[]): (u: Unit) => boolean {
  const owners = tally(base.flatMap((u) => [...new Set(named(u))]));
  const keys = new Set(side.map((u) => u.key)), left = new Set(side.flatMap(named));
  // 原封不動的另一個底稿段落不是 u 的改過版本（套同一個句型的段落彼此很像）
  const inBase = new Set(base.map((u) => u.key)), rewritten = side.filter((v) => !inBase.has(v.key));
  // 這裡只認「整段字串還在裡面」，不認「一半的相鄰兩字」：短標題彼此本來就有一半相同，會把刪掉的當成還在
  return (u) => !keys.has(u.key) && !named(u).some((w) => owners.get(w) === 1 && left.has(w)) && !rewritten.some((v) => alike(u, v) || (u.kind === v.kind && letters(v).includes(letters(u))));
}

/** compose.ts 的 keptPairs（那邊沒有匯出）。 */
function keptPairs(base: readonly Unit[], side: readonly Unit[]): Array<[number, number]> | null {
  const [inBase, inSide] = [counts(base), counts(side)];
  const sideAt = new Map(side.map((u, j) => [u.key, j]));
  const anchors: Array<[number, number]> = [];
  base.forEach((u, i) => { if (inBase.get(u.key) === 1 && inSide.get(u.key) === 1) anchors.push([i, sideAt.get(u.key)!]); });
  if (anchors.some(([, at], k) => k > 0 && at < anchors[k - 1]![1])) return null;
  const pairs: Array<[number, number]> = [];
  let i = 0, j = 0;
  for (const [ai, aj] of [...anchors, [base.length, side.length] as const]) {
    const [x, y] = [base.slice(i, ai), side.slice(j, aj)];
    const [cx, cy] = [counts(x), counts(y)];
    if ([...cx].every(([key, n]) => (cy.get(key) ?? n) === n)) {
      const places = new Map<string, number[]>();
      y.forEach((u, k) => (places.get(u.key) ?? places.set(u.key, []).get(u.key)!).push(j + k));
      const here = x.flatMap((u, k): Array<[number, number]> => (places.get(u.key)?.length ? [[i + k, places.get(u.key)!.shift()!]] : []));
      if (here.every(([, at], k) => k === 0 || here[k - 1]![1] < at)) pairs.push(...here);
    }
    if (ai < base.length) pairs.push([ai, aj]);
    [i, j] = [ai + 1, aj + 1];
  }
  return pairs;
}

/** 4.2 步驟 2：只出現一次的相同段落裡，不在最長遞增子序列的就是搬過的。回傳 [底稿編號, 這邊編號]。 */
export function movedOf(base: readonly Unit[], side: readonly Unit[]): Array<[number, number]> {
  const [inBase, inSide] = [counts(base), counts(side)];
  const sideAt = new Map(side.map((u, j) => [u.key, j]));
  const a: Array<[number, number]> = [];
  base.forEach((u, i) => { if (inBase.get(u.key) === 1 && inSide.get(u.key) === 1) a.push([i, sideAt.get(u.key)!]); });
  // tails[l]：長度 l+1 的遞增鏈裡結尾位置最小的那一個。同樣長的取底稿編號最大的結尾。
  const tails: number[] = [], prev = a.map(() => -1);
  a.forEach(([, at], k) => {
    let low = 0, high = tails.length;
    while (low < high) { const mid = (low + high) >> 1; if (a[tails[mid]!]![1] < at) low = mid + 1; else high = mid; }
    prev[k] = low ? tails[low - 1]! : -1;
    tails[low] = k;
  });
  const stayed = new Set<number>();
  for (let k = tails.at(-1) ?? -1; k >= 0; k = prev[k]!) stayed.add(k);
  return a.filter((_, k) => !stayed.has(k));
}

type Stretch = { bFrom: number; bTo: number; sFrom: number; sTo: number };
function stretches(pairs: ReadonlyArray<[number, number]>, b: number, s: number): Stretch[] {
  const out: Stretch[] = [];
  let i = 0, j = 0;
  for (const [bi, sj] of [...pairs, [b, s] as [number, number]]) {
    if (bi > i || sj > j) out.push({ bFrom: i, bTo: bi, sFrom: j, sTo: sj });
    [i, j] = [bi + 1, sj + 1];
  }
  return out;
}

/** 兩段之間的間隔：先照 joinUnits 的預設，切不回兩段才空一行。 */
function joined(lead: string, units: readonly Unit[], finalGap: string): string | null {
  const fixed = units.map((u, k) => {
    const next = units[k + 1];
    if (!next) return u;
    const two = splitUnits(joinUnits("", [u, next], "")).units.map((x) => x.key);
    return two.length === 2 && two[0] === u.key && two[1] === next.key ? u : { ...u, gap: "\n\n" };
  });
  const text = joinUnits(lead, fixed, finalGap);
  const got = splitUnits(text).units;
  return got.length === units.length && got.every((u, k) => u.key === units[k]!.key) ? text : null;
}

const letters = (u: Unit) => u.key.replace(/^[ \t]*(?:[-*+>#]+|\d{1,9}[.)])[ \t]*/, "").replace(/[^\p{L}\p{N}\p{So}]/gu, "");
/**
 * `u` 裡有沒有 `part`：整串在裡面，或 6 組以上相鄰兩字的一半在裡面。判斷和段落合併 `cut.ts` 的 `holding` 相同（常數照抄）；
 * 那邊沒有匯出，原型裡是替身，產品裡匯出共用、不另寫。
 */
function holds(u: Unit, part: Unit): boolean {
  const has = letters(u), want = letters(part);
  if (!want) return false;
  if (has.includes(want)) return true;
  if (want.length - 1 < 6) return false;
  const [p, q] = [bigrams(want), bigrams(has)];
  let shared = 0;
  for (const [k, n] of p) shared += Math.min(n, q.get(k) ?? 0);
  return shared >= 0.5 * (want.length - 1);
}

/** 4.2 步驟 3：一截裡認得出是同一段、而且和別段沒有牽連的，單獨配成一對（連著改兩段時不必整截放棄）。順序不一致就整截不切。 */
function cutApart(B: readonly Unit[], Y: readonly Unit[], s: Stretch): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  // 每一段在這一截裡有幾個相近（dice ≥ 0.5）的別段，先各算一次：逐對重算是立方的
  const both = [...B.slice(s.bFrom, s.bTo), ...Y.slice(s.sFrom, s.sTo)];
  const near = new Map<Unit, number>();
  const count = (u: Unit) => near.get(u) ?? near.set(u, both.filter((o) => o !== u && dice(o, u) >= 0.5).length).get(u)!;
  for (let i = s.bFrom; i < s.bTo; i++) for (let j = s.sFrom; j < s.sTo; j++) {
    const u = B[i]!, v = Y[j]!;
    // 認得出是同一段的兩段彼此一定相近，所以各只能有對方這一個
    if (!alike(u, v) || count(u) !== 1 || count(v) !== 1) continue;
    // 同一截裡，別的新段落是從 u 切下來的，或別的底稿段落併進了 v。那一段自己另有認得出的對象時不算（套同一個句型的段落本來就有一半相同）
    const [bs, ys] = [B.slice(s.bFrom, s.bTo), Y.slice(s.sFrom, s.sTo)];
    if (ys.some((o) => o !== v && holds(u, o) && !bs.some((b) => b !== u && alike(b, o)))
      || bs.some((o) => o !== u && holds(v, o) && !ys.some((y) => y !== v && alike(o, y)))) continue;
    const [uw, vw] = [new Set(named(u)), new Set(named(v))];
    if (B.some((o, k) => k !== i && named(o).some((w) => vw.has(w))) || Y.some((o, k) => k !== j && named(o).some((w) => uw.has(w)))) continue;
    out.push([i, j]);
  }
  return out.every(([, j], k) => k === 0 || out[k - 1]![1] < j) ? out : [];
}

export function composeMoved(base: string, sides: readonly Side[]): Merge | null {
  const changed = sides.filter((s, i) => s.text !== base && sides.findIndex((o) => o.text === s.text) === i);
  if (changed.length !== 2) return null;
  const doc = splitUnits(base), docs = changed.map((s) => splitUnits(s.text));
  const moves = docs.map((d) => movedOf(doc.units, d.units));
  if (moves.filter((m) => m.length).length !== 1) return null;
  const x = moves[0]!.length ? 0 : 1, y = 1 - x;
  const X = docs[x]!.units, Y = docs[y]!.units, B = doc.units;
  const movedB = new Set(moves[x]!.map(([i]) => i)), movedX = new Set(moves[x]!.map(([, j]) => j));

  // 步驟 3
  const keepB = B.map((_, i) => i).filter((i) => !movedB.has(i)), keepX = X.map((_, j) => j).filter((j) => !movedX.has(j));
  const [rb, rx] = [keepB.map((i) => B[i]!), keepX.map((j) => X[j]!)];
  const px = keptPairs(rb, rx), py = keptPairs(B, Y);
  if (!px || !py) return null;
  const xToBase = new Map<number, number>(moves[x]!.map(([i, j]) => [j, i]));
  for (const [i, j] of px) xToBase.set(keepX[j]!, keepB[i]!);
  for (const s of stretches(px, rb.length, rx.length)) if (s.bTo - s.bFrom === s.sTo - s.sFrom) {
    for (let k = 0; k < s.bTo - s.bFrom; k++) xToBase.set(keepX[s.sFrom + k]!, keepB[s.bFrom + k]!);
  }
  const pyCut = [...py, ...stretches(py, B.length, Y.length).flatMap((s) => cutApart(B, Y, s))].sort((a, b) => a[0] - b[0]);
  const yOf = new Map<number, number>(pyCut);
  const yStretches = stretches(pyCut, B.length, Y.length);
  for (const s of yStretches) if (s.bTo - s.bFrom === s.sTo - s.sFrom) for (let k = 0; k < s.bTo - s.bFrom; k++) yOf.set(s.bFrom + k, s.sFrom + k);

  // 步驟 4
  const order = B.map((_, i) => i).filter((i) => !movedB.has(i));
  let last = -1;
  X.forEach((_, j) => {
    const i = xToBase.get(j);
    if (i === undefined) return;
    if (movedB.has(i)) order.splice(last < 0 ? 0 : order.indexOf(last) + 1, 0, i);
    last = i;
  });
  const at = new Map(order.map((i, k) => [i, k]));

  // 步驟 5
  for (const s of yStretches) {
    const n = s.bTo - s.bFrom, m = s.sTo - s.sFrom;
    if (!n || !m) continue;
    const ids = Array.from({ length: n }, (_, k) => s.bFrom + k);
    const some = ids.some((i) => movedB.has(i));
    if (some && !ids.every((i) => movedB.has(i))) return null;
    if (ids.some((i, k) => k > 0 && at.get(i) !== at.get(ids[k - 1]!)! + 1)) return null;
    if (some && n !== m) return null;
  }
  for (const i of movedB) {
    const j = yOf.get(i);
    if (j !== undefined && Y[j]!.key !== B[i]!.key && !alike(B[i]!, Y[j]!)) return null;
  }

  // 步驟 6
  const own = (u: Unit, from: Unit[], i: number): Unit => (i === from.length - 1 ? { ...u, gap: "" } : u);
  const basePrime = order.map((i) => own(B[i]!, B, i));
  const after = new Map<number, Unit[]>(); // 底稿編號之後（-1：最前面）插入的 Y 段
  const whole = new Map<number, Unit[]>(); // 整串放在這個底稿編號的位置
  const inside = new Set<number>();
  for (const s of yStretches) {
    const run = Y.slice(s.sFrom, s.sTo).map((u, k) => own(u, Y, s.sFrom + k));
    if (s.bFrom === s.bTo) {
      const p = s.bFrom - 1, n = s.bFrom;
      let key = p;
      if (!(movedB.has(p) && movedB.has(n) && at.get(n) === at.get(p)! + 1)) while (key >= 0 && movedB.has(key)) key--;
      after.set(key, [...(after.get(key) ?? []), ...run]);
    } else if (s.bTo - s.bFrom !== s.sTo - s.sFrom) {
      whole.set(s.bFrom, run);
      for (let i = s.bFrom; i < s.bTo; i++) inside.add(i);
    }
  }
  const yUnits: Unit[] = [...(after.get(-1) ?? [])];
  for (const i of order) {
    if (inside.has(i)) yUnits.push(...(whole.get(i) ?? []));
    else {
      const j = yOf.get(i);
      if (j !== undefined) yUnits.push(own(Y[j]!, Y, j));
    }
    yUnits.push(...(after.get(i) ?? []));
  }
  const ending = (d: Doc) => d.units.at(-1)?.gap ?? d.lead;
  const basePrimeText = joined(doc.lead, basePrime, ending(doc));
  const yText = joined(docs[y]!.lead, yUnits, ending(docs[y]!));
  if (basePrimeText === null || yText === null) return null;

  // 步驟 7
  const pair = changed.map((s, k) => ({ writer: s.writer, text: k === y ? yText : s.text }));
  const runs = [pair, [pair[1]!, pair[0]!]].map((p) => ({ p, r: composeParagraphs(basePrimeText, p) }));
  // #3306 還沒有 `whole`：原型用「整篇當一處衝突」的形狀認。
  const isWhole = ({ p, r }: (typeof runs)[number]) => !!r && !r.clean && r.merged === p[0]!.text && r.conflicts.every((c) => c.base === basePrimeText && !c.before && !c.after);
  if (runs.some((run) => !run.r || isWhole(run))) return null;
  const [one, two] = runs.map((run) => run.r!);
  if (one!.clean !== two!.clean || (one!.clean && one!.merged !== two!.merged)) return null;

  // 步驟 8
  const [was, wx, wy] = [words(B), words(X), words(Y)];
  for (const r of [one!, two!]) {
    const shown = words(splitUnits(r.merged).units);
    for (const [w, n] of shown) if (n > (was.get(w) ?? 0) + Math.max(0, (wx.get(w) ?? 0) - (was.get(w) ?? 0)) + Math.max(0, (wy.get(w) ?? 0) - (was.get(w) ?? 0))) return null;
    for (const [w, n] of wx) if ((shown.get(w) ?? 0) < Math.min(n, wy.get(w) ?? 0)) return null;
  }
  return one!;
}

// ── 不該自己決定的兩種（審查 09:55 的甲、乙）。產品裡甲、乙屬於 PR #3306 的段落合併；這裡是替身，只改「問不問人」 ────

/** 甲（也是出口檢查第 5 項）：底稿某一段，一邊整段刪掉，另一邊留著認得出是它的改過版本。 */
export function deletedAndEdited(base: readonly Unit[], sides: readonly Doc[]): boolean {
  const inBase = new Set(base.map((u) => u.key));
  const gone = sides.map((d) => goneIn(base, d.units));
  const added = sides.map((d) => ({ keys: new Set(d.units.map((v) => v.key)), units: d.units.filter((v) => !inBase.has(v.key)) }));
  // 「改過的版本」也算搬走又改掉一大半的：新段落裡還有底稿那段的一半以上
  return base.some((u) => added.some(({ keys, units }) => !keys.has(u.key) && units.some((v) => editedFrom(u, v))) && gone.some((g) => g(u)));
}

/** 乙：一邊把連著的幾段併成一段，另一邊在這幾段中間放了一段從別處搬來又改過的。 */
export function joinedAroundMoved(base: readonly Unit[], sides: readonly Doc[]): boolean {
  return sides.some((joiner, k) => joiner.units.some((joint) => {
    if (base.some((b) => b.key === joint.key)) return false;
    const parts = base.flatMap((b, i) => (joint.key.includes(b.key) && !joiner.units.some((v) => v.key === b.key) ? [i] : []));
    if (parts.length < 2 || parts.at(-1)! - parts[0]! !== parts.length - 1) return false;
    const inside = base.slice(parts[0], parts.at(-1)! + 1);
    return sides.some((d, o) => {
      if (o === k) return false;
      const at = d.units.flatMap((v, j) => (inside.some((b) => b.key === v.key || alike(b, v)) ? [j] : []));
      return at.length > 1 && d.units.slice(at[0]! + 1, at.at(-1)).some((v) => !base.some((b) => b.key === v.key)
        && base.some((m, i) => !parts.includes(i) && alike(m, v) && !d.units.some((w) => w.key === m.key)));
    });
  }));
}

const wholeConflict = (base: string, sides: readonly Side[]): Merge => {
  const [first, ...rest] = sides;
  return { merged: first!.text, clean: false, conflicts: rest.map((s) => ({ base, incoming: first!.text, current: s.text, before: "", after: "" })) };
};

/** 段落合併或搬動路徑的「已合併」碰到甲、乙就改成衝突。 */
export function held(base: string, sides: readonly Side[], answer: Merge): Merge {
  if (!answer.clean) return answer;
  const doc = splitUnits(base).units, docs = sides.map((s) => splitUnits(s.text));
  return deletedAndEdited(doc, docs) || joinedAroundMoved(doc, docs) || orderLost(doc, docs, splitUnits(answer.merged)) || splitApart(doc, docs, splitUnits(answer.merged)) ? wholeConflict(base, sides) : answer;
}

// ── 出口再比一次先後（三條路都要過） ───────────────────────────────────

/** 底稿段落 → 這份文字裡的位置：先配相同而且兩邊都只有一份的，剩下的一對一認得出或改過的（兩邊都只有這一個人選）。 */
function placesIn(base: readonly Unit[], text: readonly Unit[]): Map<number, number> {
  const [inBase, inText] = [counts(base), counts(text)];
  const at = new Map(text.map((u, j) => [u.key, j]));
  const out = new Map<number, number>();
  base.forEach((u, i) => { if (inBase.get(u.key) === 1 && inText.get(u.key) === 1) out.set(i, at.get(u.key)!); });
  const used = new Set(out.values());
  const free = text.flatMap((v, j) => (used.has(j) || inBase.has(v.key) ? [] : [j]));
  const found = base.flatMap((u, i) => (out.has(i) || inText.has(u.key) ? [] : [{ i, js: free.filter((j) => editedFrom(u, text[j]!)) }]));
  const wanted = tally(found.flatMap((f) => f.js.map(String)));
  for (const { i, js } of found) if (js.length === 1 && wanted.get(String(js[0])) === 1) out.set(i, js[0]!);
  return out;
}

/**
 * 某一邊對調過先後的兩個項目，答案裡兩個都在卻不是那一邊的先後。`base` 給項目的底稿順序；照它走一遍，用樹狀陣列記
 * 「答案位置在前面的項目裡，這一邊位置最後面的是誰」，n log n。
 */
function swappedAway<K>(base: readonly K[], side: ReadonlyMap<K, number>, shown: ReadonlyMap<K, number>): boolean {
  const both = base.filter((k) => side.has(k) && shown.has(k));
  const rank = new Map([...both].sort((a, b) => shown.get(a)! - shown.get(b)!).map((k, n) => [k, n + 1]));
  const last = new Array<number>(both.length + 1).fill(-1);
  return both.some((j) => {
    for (let k = rank.get(j)! - 1; k > 0; k -= k & -k) if (last[k]! > side.get(j)!) return true;
    for (let k = rank.get(j)!; k <= both.length; k += k & -k) last[k] = Math.max(last[k]!, side.get(j)!);
    return false;
  });
}

/** 連著的幾個字母或數字（跨過標點與空白不算連著），整篇只出現一次的那些，和它在第幾個位置。 */
const SHINGLE = 4;
function onceShingles(units: readonly Unit[]): Map<string, number> {
  const all = units.flatMap((u) => (u.key.match(/[\p{L}\p{N}]+/gu) ?? [])
    .flatMap((run) => Array.from({ length: Math.max(0, run.length - SHINGLE + 1) }, (_, k) => run.slice(k, k + SHINGLE))));
  const n = tally(all);
  return new Map(all.flatMap((w, k): Array<[string, number]> => (n.get(w) === 1 ? [[w, k]] : [])));
}

/** 先後不能不見：段落比一次；段落認不出來（併、切、改掉一半）的，再用連著的 SHINGLE 個字比一次。都是 n log n。 */
export function orderLost(base: readonly Unit[], sides: readonly Doc[], merged: Doc): boolean {
  const indices = base.map((_, i) => i), shown = placesIn(base, merged.units);
  const once = onceShingles(base), grams = [...once.keys()], shownGrams = onceShingles(merged.units);
  return sides.some((d) => swappedAway(indices, placesIn(base, d.units), shown) || swappedAway(grams, onceShingles(d.units), shownGrams));
}

/** 某一邊把一段切成相鄰的兩段新段落，答案裡兩段都在，卻沒有照原樣相鄰。 */
export function splitApart(base: readonly Unit[], sides: readonly Doc[], merged: Doc): boolean {
  const inBase = new Set(base.map((u) => u.key));
  const at = new Map(merged.units.map((u, k) => [u.key, k]));
  return sides.some((d) => {
    const held = new Set(d.units.map((u) => u.key));
    const left = base.filter((u) => !held.has(u.key));
    return d.units.some((u, k) => {
      const next = d.units[k + 1];
      if (!next || inBase.has(u.key) || inBase.has(next.key) || !at.has(u.key) || !at.has(next.key)) return false;
      return at.get(next.key) !== at.get(u.key)! + 1 && left.some((b) => holds(b, u) && holds(b, next));
    });
  });
}

// ── 退回逐行合併的出口檢查（4.2「回 null 之後」） ─────────────────────────────

/** 第 k 次出現的那一段是同一個項目；只算 `keys` 裡的字。 */
function items(units: readonly Unit[], keys: ReadonlySet<string>): string {
  const seen = new Map<string, number>();
  return JSON.stringify(units.filter((u) => keys.has(u.key)).map((u) => { const k = (seen.get(u.key) ?? 0) + 1; seen.set(u.key, k); return [u.key, k]; }));
}

/** 在這一邊和別的某一段換過先後的段落（只看底稿、這邊都只出現一次的）。一次掃描：前面有比它大的，或後面有比它小的。 */
function swapped(base: readonly Unit[], side: readonly Unit[]): string[] {
  const [inBase, inSide] = [counts(base), counts(side)];
  const baseAt = new Map(base.map((u, i) => [u.key, i]));
  const at = side.filter((u) => inBase.get(u.key) === 1 && inSide.get(u.key) === 1).map((u) => baseAt.get(u.key)!);
  const minAfter = [...at];
  for (let k = at.length - 2; k >= 0; k--) minAfter[k] = Math.min(at[k]!, minAfter[k + 1]!);
  let max = -1;
  return at.flatMap((i, k) => {
    const out = max > i || (minAfter[k + 1] ?? Infinity) < i;
    max = Math.max(max, i);
    return out ? [base[i]!.key] : [];
  });
}

/** 逐行合併說「已合併」的答案哪裡不對；null＝過關。 */
export function lineAnswerProblem(base: Doc, sides: readonly Doc[], merged: Doc): "count" | "words" | "order" | "split" | "moved" | "deleted" | "glued" | null {
  const was = counts(base.units), held = sides.map((d) => counts(d.units)), got = counts(merged.units);
  const keys = new Set([was, got, ...held].flatMap((m) => [...m.keys()]));
  // 份數：相同的改動只算一次
  for (const key of keys) {
    const n = was.get(key) ?? 0, deltas = held.map((h) => (h.get(key) ?? 0) - n);
    if ((got.get(key) ?? 0) !== n + Math.max(0, ...deltas) + Math.min(0, ...deltas)) return "count";
  }
  // 詞也要數：兩邊都改了同一段，整段的份數數不到它出現兩次
  if (breaksTheTexts(base.units, sides.map((d) => d.units), merged.units, null)) return "words";
  // 順序
  if (orderLost(base.units, sides, merged)) return "order";
  if (splitApart(base.units, sides, merged)) return "split";
  const same = new Set([...keys].filter((key) => [got, ...held].every((h) => h.get(key) === was.get(key))));
  const baseOrder = items(base.units, same);
  const reordered = new Set(sides.map((d) => items(d.units, same)).filter((o) => o !== baseOrder));
  if (reordered.size > 1 || items(merged.units, same) !== (reordered.size ? [...reordered][0] : baseOrder)) return "order";
  // 換過先後的段落不能不見：哪一段「算搬的」常有兩種說法（甲乙對調），所以兩邊都算。有一邊整段刪掉的除外
  const gone = sides.map((d) => goneIn(base.units, d.units));
  const erased = new Set(base.units.filter((u) => gone.some((g) => g(u))).map((u) => u.key));
  // 答案裡是它改過的版本也算在：放在哪裡由上面的先後檢查管
  const inBase = new Set(was.keys()), edited = merged.units.filter((v) => !inBase.has(v.key));
  const byKey = new Map(base.units.map((u) => [u.key, u]));
  const shown = (key: string) => got.has(key) || edited.some((v) => editedFrom(byKey.get(key)!, v));
  if (sides.some((d) => swapped(base.units, d.units).some((key) => !erased.has(key) && !shown(key)))) return "moved";
  if (deletedAndEdited(base.units, sides)) return "deleted";
  // 黏住下一段（splitUnits 看不出來的那種）。條件和段落合併 compose.ts 的 apart 相同：沒有版本原本這樣相鄰、中間沒有空行，清單接清單除外
  const stood = (a: Unit, b: Unit) => JSON.stringify([a.key, a.gap, b.key]);
  const written = new Set([base, ...sides].flatMap((d) => d.units.slice(1).map((b, k) => stood(d.units[k]!, b))));
  const glued = merged.units.some((u, k) => {
    const next = merged.units[k + 1];
    return !!next && !(u.kind === "list" && next.kind === "list") && !/\n[ \t]*\r?\n/.test(u.gap) && !written.has(stood(u, next));
  });
  return glued ? "glued" : null;
}

export function checkedLines(base: string, sides: readonly Side[], lines: Merge): { answer: Merge; refused: string | null } {
  const doc = splitUnits(base), docs = sides.map((s) => splitUnits(s.text)), merged = splitUnits(lines.merged);
  const problem = lines.clean
    ? lineAnswerProblem(doc, docs, merged)
    : breaksTheTexts(doc.units, docs.map((d) => d.units), merged.units, lines.conflicts.flatMap((c) => splitUnits(c.current).units)) ? "conflict" : null;
  return problem ? { refused: problem, answer: wholeConflict(base, sides) } : { answer: lines, refused: null };
}

/** 要兩兩比的段落對數上限。只看文字、不看時鐘，每台算出來相同。 */
export const MAX_PARAGRAPH_PAIRS = 250_000;

/** 底稿裡有某一邊沒原樣留著的段落數 × 各邊新出現的段落數。一次掃描就能算。 */
export function pairsToCompare(base: string, sides: readonly Side[]): number {
  const doc = splitUnits(base).units, inBase = new Set(doc.map((u) => u.key));
  const held = sides.map((s) => splitUnits(s.text).units);
  const keys = held.map((units) => new Set(units.map((u) => u.key)));
  return doc.filter((u) => keys.some((k) => !k.has(u.key))).length * held.reduce((n, units) => n + units.filter((u) => !inBase.has(u.key)).length, 0);
}

/** `services/noteMerge/paragraphs.ts` 的單一入口：一定有答案。兩邊版本：`sides[0]` 是衝突時顯示的那邊。 */
export function mergeVersions(base: string, sides: readonly Side[]): { answer: Merge; path: Path; refused: string | null } {
  if (pairsToCompare(base, sides) > MAX_PARAGRAPH_PAIRS) return { answer: wholeConflict(base, sides), path: "lines", refused: "over budget" };
  const composed = composeParagraphs(base, sides);
  if (composed) return { answer: held(base, sides, composed), path: "compose", refused: null };
  const moved = composeMoved(base, sides);
  if (moved) return { answer: held(base, sides, moved), path: "moved", refused: null };
  return { ...checkedLines(base, sides, mergeBody(base, sides[0]!.text, sides[1]!.text)), path: "lines" };
}
