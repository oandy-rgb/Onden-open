// 動作清單、歷史的產生（窮舉與隨機）、性質檢查。性質編號 P1… 對到 ../../../block-model-findings.md 的表。
import { makeRng } from "../prng.js";
import { RULES, withRule } from "../tiebreak/variantEngine.js";
import type { PatchOp } from "../types.js";
import { NotStorable, Replica } from "./editor.js";
import { bodyOf, conflictNotes, makeRef, openPairs, replay, resolveRef, shownChars, viewBlocks, type Change, type Ref, type State, type Variant } from "./model.js";

const E = (await import("../tiebreak/gen/engine.js")) as typeof import("../proto/engine.js");

export type Act =
  | { t: "typeStart" | "typeEnd" | "delLast" | "split" | "join" | "addLine" | "addPara" | "addBlank" | "fillBlank" | "delBlock" | "tag" | "cut" | "resolve"; k: number }
  | { t: "move" | "moveSection"; k: number; j: number }
  | { t: "paste"; j: number };

export const PROPS = ["P1 收斂", "P2 不丟不重", "P3 同現在的引擎", "P4 勝方看到的", "P5 引用", "P6 打字跟著搬走的區塊", "P7 兩邊搬同一塊只剩一份", "P8 打什麼看到什麼", "P9 只有搬移時每塊原樣各一份", "P10 存得進位置格式", "P11 藏起來的字在衝突說明裡找得到", "P12 後到的紀錄不拆開同一台打好的字"] as const;
export type Prop = (typeof PROPS)[number] | "例外";

export const BASE_DOCS = {
  small: "ab\n\n![p](u)\n\n|x|\n|y|",
  list: "- a\n  - b\n\n## t\n\ncd",
  paras: "aa\n\nbb\n\ncc",
  rich: "## h\n\nab cd\n\n![p](u)\n\n|x|\n|y|\n\n- a\n  - b\n\n> q\n\n```\nk\n```",
};

/** 畫面上第 k 個區塊的起訖（正文的字元位置）與種類。 */
function blockSpansOf(r: Replica) {
  const st = r.state();
  const pairs = openPairs(st);
  const { lines, blocks } = viewBlocks(st, shownChars(st, pairs));
  const starts: number[] = [];
  lines.text.reduce((at, l, i) => { starts[i] = at; return at + l.length + 1; }, 0);
  const solid = blocks.filter((b) => b.kind !== "blank");
  const level = (i: number) => /^#*/.exec(lines.text[solid[i]!.from]!)![0].length;
  const sectionSize = (k: number) => {
    let n = 1;
    while (k + n < solid.length && !(solid[k + n]!.kind === "heading" && level(k + n) <= level(k))) n++;
    return n;
  };
  return solid.map((b, i) => ({
    sectionSize: sectionSize(i),
    kind: b.kind, from: starts[b.from]!, to: starts[b.to]! + lines.text[b.to]!.length,
    firstLen: lines.text[b.from]!.length, conflicted: lines.ids.slice(b.from, b.to + 1).some((l) => l.some((c) => pairs.some((p) => p.contested(c)))),
  }));
}

/** 這台現在做得了的動作。 */
export function actions(r: Replica, menu: ReadonlySet<Act["t"]>, pending: Change | null): Act[] {
  const spans = blockSpansOf(r);
  const n = spans.length;
  const out: Act[] = [];
  for (let k = 0; k < n; k++) {
    const s = spans[k]!;
    for (const t of ["typeStart", "typeEnd", "addLine", "addPara", "addBlank", "delBlock", "tag", "cut"] as const) if (menu.has(t)) out.push({ t, k });
    if (menu.has("resolve") && s.conflicted) out.push({ t: "resolve", k });
    if (menu.has("delLast") && s.to > s.from) out.push({ t: "delLast", k });
    if (menu.has("split") && s.kind === "para" && s.firstLen >= 2) out.push({ t: "split", k });
    if (menu.has("join") && k > 0) out.push({ t: "join", k });
    if (menu.has("move")) for (let j = 0; j < n; j++) if (j !== k) out.push({ t: "move", k, j });
    if (menu.has("moveSection") && s.kind === "heading") for (let j = 0; j <= n - s.sectionSize; j++) if (j !== k) out.push({ t: "moveSection", k, j });
  }
  // 先存空行、之後（可能交換過了）才在空行上打字。
  if (menu.has("fillBlank")) r.body().split("\n").forEach((l, k) => { if (l === "") out.push({ t: "fillBlank", k }); });
  if (pending && menu.has("paste")) for (let j = 0; j <= n; j++) out.push({ t: "paste", j });
  return out;
}

export class Violation extends Error { constructor(readonly prop: Prop, msg: string) { super(msg); } }

const addedLine: Record<string, string> = { table: "\n|z|", item: "\n  - z", quote: "\n> z", code: "\nz", para: "\nz", picture: "\nz", heading: "\nz" };

/** 做一個動作。回傳產生的修改。打字類的動作順便檢查 P8。 */
export function perform(r: Replica, a: Act, pending: Change | null): Change {
  try { return act(r, a, pending); }
  catch (e) { throw e instanceof NotStorable ? new Violation("P10 存得進位置格式", `${r.agent} ${a.t}：${e.message}`) : e; }
}

function act(r: Replica, a: Act, pending: Change | null): Change {
  if (a.t === "move") return r.move(a.k, a.j);
  if (a.t === "moveSection") return r.move(a.k, a.j, true);
  if (a.t === "paste") return r.paste(pending!, a.j);
  if (a.t === "cut") return r.cut(a.k);
  if (a.t === "resolve") {
    const before = r.body();
    const c = r.resolve(a.k);
    if (r.body() !== before) throw new Violation("P8 打什麼看到什麼", `按解決卻改了畫面：${JSON.stringify(before)} → ${JSON.stringify(r.body())}`);
    return c;
  }
  if (a.t === "fillBlank") {
    const before = r.body();
    const at = before.split("\n").slice(0, a.k).reduce((n, l) => n + l.length + 1, 0);
    const c = r.splice(at, 0, "f");
    const want = before.slice(0, at) + "f" + before.slice(at);
    if (r.body() !== want) throw new Violation("P8 打什麼看到什麼", `${r.agent} fillBlank：期望 ${JSON.stringify(want)}，看到 ${JSON.stringify(r.body())}`);
    return c;
  }
  const spans = blockSpansOf(r);
  const s = spans[a.k]!;
  const [pos, del, ins]: [number, number, string] =
    a.t === "typeStart" ? [s.from, 0, "x"]
    : a.t === "typeEnd" ? [s.to, 0, "y"]
    : a.t === "addLine" ? [s.to, 0, addedLine[s.kind]!]
    : a.t === "addPara" ? [s.to, 0, "\n\nw"]
    : a.t === "addBlank" ? [s.to, 0, "\n\n"]
    : a.t === "tag" ? [s.from + s.firstLen, 0, " {t}"]
    : a.t === "delLast" ? [s.to - 1, 1, ""]
    : a.t === "split" ? [s.from + 1, 0, "\n\n"]
    : a.t === "join" ? [spans[a.k - 1]!.to, s.from - spans[a.k - 1]!.to, ""]
    : [s.from, s.to - s.from, ""];
  const before = r.body();
  const c = r.splice(pos, del, ins);
  const want = before.slice(0, pos) + ins + before.slice(pos + del);
  if (r.body() !== want) throw new Violation("P8 打什麼看到什麼", `${r.agent} ${a.t}：期望 ${JSON.stringify(want)}，看到 ${JSON.stringify(r.body())}`);
  return c;
}

export interface Step { device: number; act: Act }
export interface History { changes: Change[]; steps: Step[]; refs: Ref[] }

/** 因果合法的所有順序（超過 cap 就停）。 */
export function linearExtensions(changes: readonly Change[], cap: number): Change[][] {
  const out: Change[][] = [];
  const done = new Set<string>(), seq: Change[] = [];
  const rec = () => {
    if (out.length >= cap) return;
    if (seq.length === changes.length) { out.push([...seq]); return; }
    for (const c of changes) {
      if (done.has(c.id) || !c.parents.every((p) => done.has(p))) continue;
      done.add(c.id); seq.push(c);
      rec();
      done.delete(c.id); seq.pop();
    }
  };
  rec();
  return out;
}

/** 一個隨機的因果合法順序。 */
function shuffled(changes: readonly Change[], rng: ReturnType<typeof makeRng>): Change[] {
  const done = new Set<string>(), out: Change[] = [];
  while (out.length < changes.length) {
    const ready = changes.filter((c) => !done.has(c.id) && c.parents.every((p) => done.has(p)));
    const c = ready[rng.int(ready.length)]!;
    done.add(c.id); out.push(c);
  }
  return out;
}

/** 同一份歷史餵給現在的引擎（bench/src/proto，推薦的同點規則）。沒有單位的修改不進引擎，它的子修改直接接到它的父修改上。 */
function engineText(st: State, changes: readonly Change[]): string {
  const log = E.buildOpLog({ txns: [] });
  const last = new Map<string, number>(); // 有單位的修改 → 它最後一個單位
  const frontier = new Map<string, string[]>(); // 修改 → 代表它的那些有單位的修改
  let n = 0;
  for (const c of changes) {
    let up = [...new Set(c.parents.flatMap((p) => frontier.get(p)!))];
    up = up.filter((u) => !up.some((v) => v !== u && st.anc.get(v)!.has(u)));
    if (c.patch.length === 0) { frontier.set(c.id, up); continue; }
    log.nextSeq[c.agent] = c.seq;
    E.appendTxns(log, [{ agent: c.agent, start: n, parents: up.map((u) => last.get(u)!), ops: c.patch as PatchOp[] }], false);
    n += c.patch.length;
    last.set(c.id, n - 1);
    frontier.set(c.id, [c.id]);
  }
  return withRule(RULES.maxAsc, () => E.replay(log));
}

function fingerprint(st: State, refs: readonly Ref[]) {
  const pairs = openPairs(st);
  const shown = shownChars(st, pairs);
  return JSON.stringify([st.str(st.mergedChars()), st.str(shown), pairs.map((p) => [p.id, p.winner.id]), refs.map((ref) => resolveRef(st, shown, ref))]);
}

export interface Checked { fired: Partial<Record<Prop, number>> }

/** 一份歷史的所有性質。fired＝這條性質在這份歷史上真的比了幾次（0 就是沒測到）。 */
export function check(h: History, variant: Variant, orders: number): Checked {
  const fired: Partial<Record<Prop, number>> = {};
  const hit = (p: Prop) => { fired[p] = (fired[p] ?? 0) + 1; };
  const bad = (p: Prop, msg: string): never => { throw new Violation(p, msg); };
  const all = h.changes;
  const st = replay(all, variant);
  const pairs = openPairs(st);
  const shown = shownChars(st, pairs);
  const body = bodyOf(st.str(shown));

  // P1：任何因果合法的到達順序，同一份結果。
  // 列舉被截斷時，前幾個順序只換得到最後幾筆，所以再加幾個隨機的順序（種子固定，重播得出同一批）。
  const ext = linearExtensions(all, orders);
  if (ext.length > 1) {
    const rng = makeRng(all.length);
    if (ext.length === orders) for (let i = 0; i < orders; i++) ext.push(shuffled(all, rng));
    const want = fingerprint(st, h.refs);
    for (const order of ext) {
      const got = fingerprint(replay(order, variant), h.refs);
      if (got !== want) bad("P1 收斂", `${want}\n≠ ${got}`);
    }
    hit("P1 收斂");
  }

  // P2：每個字元剛好出現一次（刪掉的也算）。
  const order = st.displayOrder();
  if (order.length !== st.chars.size || new Set(order).size !== order.length) bad("P2 不丟不重", `字元 ${st.chars.size} 個，畫面序列 ${order.length} 個（不同的 ${new Set(order).size}）`);
  hit("P2 不丟不重");

  // P3：沒有搬移也沒有取消刪除的歷史，和現在的引擎逐字相同；再沒有衝突，畫面也相同。
  if (all.every((c) => !c.move && c.undel.length === 0)) {
    const want = engineText(st, all);
    const got = st.str(st.mergedChars());
    if (got !== want) bad("P3 同現在的引擎", `引擎 ${JSON.stringify(want)}，模型 ${JSON.stringify(got)}`);
    if (pairs.length === 0 && body !== bodyOf(want)) bad("P3 同現在的引擎", `沒有衝突但畫面 ${JSON.stringify(body)}`);
    hit("P3 同現在的引擎");
  }

  // P11：衝突畫面藏起來的字（合併文字有、畫面沒有的），一定出現在某個開著的衝突的說明裡。
  if (pairs.length > 0) {
    const visibleNow = new Set(shown);
    const hidden = st.mergedChars().filter((c) => !visibleNow.has(c) && st.chars.get(c)!.ch !== "\n");
    if (hidden.length > 0) {
      const noted = new Set(conflictNotes(st, pairs).flatMap((n) => n.chars));
      const lost = hidden.filter((c) => !noted.has(c));
      if (lost.length > 0) bad("P11 藏起來的字在衝突說明裡找得到", `${JSON.stringify(st.str(lost))} 不在任何說明裡；畫面 ${JSON.stringify(body)}，合併 ${JSON.stringify(st.str(st.mergedChars()))}`);
      hit("P11 藏起來的字在衝突說明裡找得到");
    }
  }

  // P4：衝突的單位裡，看到的就是勝方寫完時看到的。
  const losers = new Set(pairs.map((p) => p.loser.id));
  for (const p of pairs) {
    const w = p.winner;
    if (losers.has(w.id)) continue;
    const seen = new Set([...st.anc.get(w.id)!, w.id]);
    // 只比「勝方以外的修改全是這一輪的輸方」的情形：否則畫面本來就該多出後來的字。
    if (!all.every((c) => seen.has(c.id) || pairs.some((q) => q.winner.id === w.id && q.loser.id === c.id))) continue;
    const ws = replay(all.filter((c) => seen.has(c.id)), variant);
    const want = ws.str(shownChars(ws).filter((c) => p.contested(c)));
    const got = st.str(shown.filter((c) => p.contested(c)));
    if (got !== want) bad("P4 勝方看到的", `勝方 ${w.id} 看到 ${JSON.stringify(want)}，合併後 ${JSON.stringify(got)}`);
    hit("P4 勝方看到的");
  }

  // P5：引用。
  const visible = new Set(shown);
  const { lines, blocks } = viewBlocks(st, shown);
  for (const ref of h.refs) {
    const t = resolveRef(st, shown, ref);
    const alive = ref.chars.filter((c) => visible.has(c) && blocks.some((b) => b.kind !== "blank" && lines.ids.slice(b.from, b.to + 1).some((l) => l.includes(c))));
    const name = JSON.stringify(st.str(ref.chars));
    if (alive.length === 0) { if (t.state !== "lost") bad("P5 引用", `${name} 一個字都不剩卻指到區塊`); }
    else {
      if (t.state === "lost") bad("P5 引用", `${name} 還有 ${alive.length} 個字卻說遺失`);
      else {
        if (!ref.chars.some((c) => t.chars.includes(c))) bad("P5 引用", `${name} 指到不含它任何字的區塊 ${JSON.stringify(st.str(t.chars))}`);
        if (alive.length === ref.chars.length && t.state !== "sure") bad("P5 引用", `${name} 的字全在卻要確認`);
        const tagged = /\{[^{}]+\}/.test(st.str(t.chars));
        if (!tagged && !t.chars.includes(alive[0]!)) bad("P5 引用", `${name} 沒有落在第一個還在的字`);
      }
    }
    hit("P5 引用");
  }

  // P12：某一版裡已經相連的兩個字（後一個是同一台接在前一個後面打的），收齊所有紀錄後仍照原順序、同一行。
  // 不比：其中一個後來被刪掉；有人在它們之間按了換行（見 pressedBetween）；兩個字沒被搬開，而插到中間的區塊來自一次
  // 記不成「放在 right 前面」的搬移（editor.ts anchorBefore 退回的情形），或搬的當下 right 就是第二個字、
  // 而它那時是刪掉的（區塊放在它前面，之後它回來）。都是已知限制。
  const unanchored = (m: Change) => {
    const { left, right } = m.move!;
    if (right === null || left?.includes("@")) return true;
    const before = st.slots.find((s) => s.key === right)!.left;
    return left !== before && st.slots.some((o) => o.cls === 1 && o.rank !== m && o.left === before && o.right === right);
  };
  const mine = (ch: string) => ch.split(":")[0];
  const where = new Map(st.mergedChars().map((c, i) => [c, i]));
  const merged = st.mergedChars();
  // 「有人在兩者之間按了換行」：兩字之間的每個換行，順著打它時左邊的字往回走，只經過兩字之間的字就走到前一個字。
  const pressedBetween = (gap: readonly string[], p: string) => {
    const newlines = gap.filter((x) => st.chars.get(x)!.ch === "\n");
    const inside = new Set(gap);
    return newlines.length > 0 && newlines.every((nl) => {
      let c = st.chars.get(nl)!.after;
      while (c !== null && c !== p && inside.has(c)) c = st.chars.get(c)!.after;
      return c === p;
    });
  };
  const compared = new Set<string>();
  for (const c of all.slice(1)) {
    let version: string[] | null = null;
    for (const u of c.units) {
      if (u.k !== "ins" || u.ch === "\n") continue;
      const p = st.chars.get(u.id)!.after;
      if (p === null || mine(p) !== mine(u.id) || st.chars.get(p)!.ch === "\n" || compared.has(u.id)) continue;
      const i = where.get(p), j = where.get(u.id);
      if (i === undefined || j === undefined || (j > i && pressedBetween(merged.slice(i + 1, j), p))) continue;
      version ??= replay(all.filter((x) => x.id === c.id || st.anc.get(c.id)!.has(x.id)), variant).mergedChars();
      const at = version.indexOf(p);
      if (at < 0 || version[at + 1] !== u.id) continue;
      compared.add(u.id);
      const rank = (x: string) => st.winner.get(x)!.rank;
      const deletedThen = (m: Change) => m.move!.right?.split("@")[0] === u.id && replay(all.filter((x) => x.id === m.id || st.anc.get(m.id)!.has(x.id)), variant).isDeleted(u.id);
      if (rank(p) === rank(u.id) && merged.slice(i + 1, j).some((x) => { const m = rank(x); return m?.move && m !== rank(p) && (unanchored(m) || deletedThen(m)); })) continue;
      if (j < i || merged.slice(i + 1, j).some((x) => st.chars.get(x)!.ch === "\n")) bad("P12 後到的紀錄不拆開同一台打好的字", `${c.agent} 打完 ${c.id} 時 ${JSON.stringify(st.str([p, u.id]))} 相連，收齊後 ${JSON.stringify(st.str(merged))}`);
      hit("P12 後到的紀錄不拆開同一台打好的字");
    }
  }

  // P6、P7：兩筆同時的修改（底稿之後），其中有搬移。
  const rest = all.slice(1);
  const [a, b] = rest;
  if (rest.length === 2 && a && b && !st.anc.get(b.id)!.has(a.id) && !st.anc.get(a.id)!.has(b.id)) {
    const baseState = replay(all.slice(0, 1), variant);
    const baseShown = shownChars(baseState);
    const bv = viewBlocks(baseState, baseShown);
    const solid = bv.blocks.filter((x) => x.kind !== "blank");
    const textOf = (k: number) => bv.lines.text.slice(solid[k]!.from, solid[k]!.to + 1).join("\n");
    const times = (hay: string, needle: string) => hay.split(needle).length - 1;
    const sa = h.steps[0]!.act, sb = h.steps[1]!.act;
    for (const [mi, m, ei, e] of [[0, sa, 1, sb], [1, sb, 0, sa]] as const) {
      if (m.t !== "move") continue;
      void mi;
      if ((e.t === "typeStart" || e.t === "typeEnd" || e.t === "addLine" || e.t === "split" || e.t === "delLast" || e.t === "tag") && e.k === m.k) {
        // 打字那台看到的這一塊（含它新加的列），合併後應該整段連在一起，而且只有一份。
        const es = replay(all.filter((c) => c.id === all[0]!.id || c.id === rest[ei]!.id), variant);
        const eb = bodyOf(es.str(shownChars(es)));
        const old = textOf(m.k);
        const start = bv.lines.text.slice(0, solid[m.k]!.from).reduce((n, l) => n + l.length + 1, 0);
        const grown = eb.slice(start, start + old.length + eb.length - bodyOf(baseState.str(baseShown)).length);
        if (grown && times(body, grown) !== 1) bad("P6 打字跟著搬走的區塊", `區塊 ${JSON.stringify(grown)}，合併後 ${JSON.stringify(body)}`);
        hit("P6 打字跟著搬走的區塊");
      }
      if (e.t === "move" && e.k === m.k && mi === 0) {
        const needle = textOf(m.k);
        if (times(body, needle) !== 1) bad("P7 兩邊搬同一塊只剩一份", `${JSON.stringify(needle)} 在 ${JSON.stringify(body)} 出現 ${times(body, needle)} 次`);
        hit("P7 兩邊搬同一塊只剩一份");
      }
    }
  }
  // P9：整段歷史只有搬移時，底稿的每個區塊原樣各有一份，沒有被撕開、黏住或複製。
  if (all.length > 1 && h.steps.every((s) => s.act.t === "move" || s.act.t === "moveSection")) {
    const blockTexts = (v: State, ids: readonly string[]) => {
      const { lines: l, blocks: bs } = viewBlocks(v, ids);
      return JSON.stringify(bs.filter((x) => x.kind !== "blank").map((x) => l.text.slice(x.from, x.to + 1).join("\n")).sort());
    };
    const first = replay(all.slice(0, 1), variant);
    const want = blockTexts(first, shownChars(first)), got = blockTexts(st, shown);
    if (got !== want) bad("P9 只有搬移時每塊原樣各一份", `底稿的區塊 ${want}，合併後 ${got}`);
    hit("P9 只有搬移時每塊原樣各一份");
  }

  return { fired };
}

// ── 窮舉 ──

export interface Space { doc: string; devices: number; ops: number; menu: ReadonlySet<Act["t"]> }

/** 每一步：哪一台、它這時收到了哪些（任何因果封閉的集合＝任何送達順序與時機）、做哪個動作。 */
export function exhaustive(space: Space, variant: Variant, visit: (h: History) => boolean | void): number {
  const founder = new Replica("base", variant);
  const base = founder.base(space.doc);
  const bs = founder.state();
  const refs = viewBlocks(bs, shownChars(bs)).blocks.filter((b) => b.kind !== "blank").map((_, i) => makeRef(bs, shownChars(bs), i));
  const devices = Array.from({ length: space.devices }, (_, i) => new Replica(`n${i}`, variant));
  for (const d of devices) d.receive(base);
  const made: Change[] = [base];
  const steps: Step[] = [];
  const pending: Array<Change | null> = devices.map(() => null);
  let count = 0, stop = false;

  const closedSupersets = (have: readonly Change[]): Change[][] => {
    const extra = made.filter((c) => !have.some((x) => x.id === c.id));
    const out: Change[][] = [];
    for (let mask = 0; mask < 1 << extra.length; mask++) {
      const add = extra.filter((_, i) => mask & (1 << i));
      const set = new Set([...have, ...add].map((c) => c.id));
      if (add.every((c) => c.parents.every((p) => set.has(p)))) out.push(add);
    }
    return out;
  };

  const rec = (op: number, used: number) => {
    if (stop) return;
    if (op === space.ops) {
      count++;
      if (visit({ changes: [...made], steps: [...steps], refs }) === false) stop = true;
      return;
    }
    // 裝置對稱：沒用過的裝置只開下一台。
    for (let d = 0; d < Math.min(space.devices, used + 1) && !stop; d++) {
      const r = devices[d]!;
      const log = [...r.log], seq = r.nextSeq;
      for (const add of closedSupersets(log)) {
        for (const c of add) r.receive(c);
        const had = r.log.length, keep = pending[d]!;
        for (const act of actions(r, space.menu, keep)) {
          let c: Change;
          try { c = perform(r, act, keep); } catch (err) {
            steps.push({ device: d, act });
            count++;
            if (visit({ changes: [...made], steps: [...steps], refs: [], ...{ error: err } } as History) === false) stop = true;
            steps.pop(); r.log.length = had; r.nextSeq = seq;
            continue;
          }
          made.push(c); steps.push({ device: d, act });
          pending[d] = act.t === "cut" ? c : act.t === "paste" ? null : keep;
          rec(op + 1, Math.max(used, d + 1));
          made.pop(); steps.pop(); pending[d] = keep;
          r.log.length = had; r.nextSeq = seq;
          if (stop) break;
        }
        r.log = [...log];
        if (stop) break;
      }
    }
  };
  rec(0, 0);
  return count;
}
