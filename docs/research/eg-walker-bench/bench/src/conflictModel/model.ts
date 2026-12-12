// 內文衝突層的模型：照 ../../../conflict-model.md 逐條實作（註解裡的 R1…R8 對到那份文件）。
// 位置與同一點並行插入的先後完全交給現有引擎（proto/engine.ts 經 tiebreak/variantEngine.ts 換成推薦規則
// FugueMax＋(來源節點 id, 序號) 升冪）；這裡只加「修改層」：修改的祖先、衝突、勝負、系統反向修改。
import { RULES, withRule } from "../tiebreak/variantEngine.js";
import type { OpLog } from "../proto/engine.js";
import type { PatchOp } from "../types.js";
import { TextBuf } from "../textBuf.js";
import * as cgLib from "../vendor/eg-walker-reference/causal-graph.js";

const E = (await import("../tiebreak/gen/engine.js")) as typeof import("../proto/engine.js");
const RULE = RULES.maxAsc;
const FULL_OPTS = { rle: false, chunkMax: 64, skipLinear: false };

export type Kind = "user" | "resolve" | "revert";

/** R1：一筆修改。ops 是依序套用的單位操作（每個只插一個字或刪一個字）。 */
export interface Change {
  id: string;
  agent: string;
  seq: number;
  kind: Kind;
  /** 混合邏輯時鐘，修改內容的一部分 */
  at: number;
  parents: string[];
  unitParents: string[];
  ops: PatchOp[];
  resolves?: string[];
  reverts?: string;
}

/**
 * 正確版＝"ok"。其餘是反向對照（故意做壞，用來證明性質測試抓得到）：
 *  localRevertId：反向修改用本機遞增編號（每台各自產生就是不同的兩筆）；
 *  arrivalLater：「較晚」用收到的順序；
 *  staleRevert：反向修改接在產生當下的 heads 後面，位置卻沿用 x 當時的版本（忽略之後的並行修改）。
 */
export type Variant = "ok" | "localRevertId" | "arrivalLater" | "staleRevert";

export interface Conflict { id: string; winner: string; loser: string }
export interface State { text: string; conflicts: Conflict[]; reverts: Array<{ id: string; target: string; ops: PatchOp[] }> }

export const unitKey = (agent: string, seq: number): string => `${agent}#${seq}`;
export const pairId = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
const REVERT_PREFIX = "~r/";

interface Analysis {
  text: string;
  /** 全部字元（含已刪）的 LV，依文件先後 */
  order: number[];
  /** LV → 在 order 裡的位置 */
  posOf: Int32Array;
  /** LV → 刪掉它的修改 id */
  deleters: Map<number, string[]>;
  /** 刪除單位的 LV → 被刪字元的 LV */
  delTarget: Map<number, number>;
}

export interface Derived {
  state: State;
  /** 所有「同時＋同一段落」的配對（含已解決），P3 用 */
  overlapping: Array<{ id: string; winner: string; loser: string; resolved: boolean }>;
  losers: Set<string>;
  /** 目前可見字元的插入修改 id，依文件先後（測試挑段落用） */
  visibleBy: string[];
}

export class Node {
  readonly changes = new Map<string, Change>();
  readonly order: Change[] = [];
  private arrival = new Map<string, number>();
  private anc = new Map<string, Set<string>>();
  private heads = new Set<string>();
  private log: OpLog = E.buildOpLog({ txns: [] });
  private unitLv = new Map<string, number>();
  /** LV → 單位鍵、所屬修改 id、插入的字（刪除單位為 null） */
  private lvKey: string[] = [];
  private lvChange: string[] = [];
  private lvChar: Array<string | null> = [];
  private nextSeq = 0;
  private revertCounter = 0;
  private revertOf = new Map<string, string[]>();
  private pairCache = new Map<string, boolean>();
  private derivedCache: Derived | null = null;
  clock = 0;

  constructor(readonly agent: string, readonly variant: Variant = "ok", readonly skew = 0) {}

  has(id: string): boolean { return this.changes.has(id); }
  ready(c: Change): boolean { return c.parents.every((p) => this.changes.has(p)); }
  ancestors(id: string): Set<string> { return this.anc.get(id)!; }
  signature(): string { return [...this.changes.keys()].sort().join(","); }

  /** 加入一筆修改（本機或收到的）。已經有同 id 的就丟掉，回傳 false。 */
  add(c: Change): boolean {
    if (this.changes.has(c.id)) return false;
    if (!this.ready(c)) throw new Error(`因果順序錯：${c.id} 的父修改還沒到`);
    const a = new Set<string>();
    for (const p of c.parents) { a.add(p); for (const x of this.anc.get(p)!) a.add(x); }
    this.anc.set(c.id, a);
    for (const p of c.parents) this.heads.delete(p);
    this.heads.add(c.id);
    this.changes.set(c.id, c);
    this.arrival.set(c.id, this.order.length);
    this.order.push(c);
    if (c.reverts !== undefined) {
      const l = this.revertOf.get(c.reverts) ?? [];
      l.push(c.id);
      this.revertOf.set(c.reverts, l);
    }
    if (c.ops.length > 0) {
      const start = this.lvKey.length;
      this.log.nextSeq[c.agent] = c.seq;
      E.appendTxns(this.log, [{ agent: c.agent, start, parents: c.unitParents.map((k) => this.lv(k)), ops: c.ops }], false);
      c.ops.forEach((op, i) => {
        const k = unitKey(c.agent, c.seq + i);
        this.unitLv.set(k, start + i);
        this.lvKey.push(k);
        this.lvChange.push(c.id);
        this.lvChar.push(op[1] > 0 ? null : op[2]);
      });
    }
    this.derivedCache = null;
    return true;
  }

  private lv(k: string): number {
    const v = this.unitLv.get(k);
    if (v === undefined) throw new Error(`沒有單位 ${k}`);
    return v;
  }

  private engineHeads(): string[] { return this.log.cg.heads.map((lv) => this.lvKey[lv]!); }

  /** 本機產生一筆修改（R1）。ops 以目前內文為準、依序套用。 */
  local(kind: Kind, ops: PatchOp[], extra: Partial<Change> = {}): Change {
    const parents = [...this.heads].sort();
    const maxAt = parents.reduce((m, p) => Math.max(m, this.changes.get(p)!.at), -Infinity);
    const c: Change = {
      id: unitKey(this.agent, this.nextSeq), agent: this.agent, seq: this.nextSeq, kind,
      at: Math.max(this.clock + this.skew, maxAt + 1), parents, unitParents: this.engineHeads(), ops, ...extra,
    };
    this.nextSeq += Math.max(1, ops.length);
    this.add(c);
    this.settle();
    return c;
  }

  // ---- 重播與分析 ----

  private analyze(): Analysis {
    return withRule(RULE, () => {
      const text = new TextBuf();
      const ctx = new E.Ctx(this.log, text, FULL_OPTS, null, []);
      E.traverse(ctx, 0, this.lvKey.length);
      const order: number[] = [];
      for (const ch of ctx.seq.chunks) for (const r of ch.runs) for (let i = 0; i < r.len; i++) order.push(r.lv + i);
      const posOf = new Int32Array(this.lvKey.length).fill(-1);
      order.forEach((lv, i) => { posOf[lv] = i; });
      const deleters = new Map<number, string[]>();
      const delTarget = new Map<number, number>();
      for (const e of ctx.delT) for (let j = 0; j < e.n; j++) {
        delTarget.set(e.d + j, e.t + j);
        const l = deleters.get(e.t + j) ?? [];
        l.push(this.lvChange[e.d + j]!);
        deleters.set(e.t + j, l);
      }
      return { text: text.toString(), order, posOf, deleters, delTarget };
    });
  }

  /** 某個版本（修改集合）的內文：只拿那些修改重播（P3 與反向修改用）。 */
  checkout(version: Set<string>): string {
    const log = E.buildOpLog({ txns: [] });
    const lvOf = new Map<string, number>();
    let n = 0;
    for (const c of this.order) {
      if (!version.has(c.id) || c.ops.length === 0) continue;
      log.nextSeq[c.agent] = c.seq;
      E.appendTxns(log, [{ agent: c.agent, start: n, parents: c.unitParents.map((k) => lvOf.get(k)!), ops: c.ops }], false);
      c.ops.forEach((_, i) => lvOf.set(unitKey(c.agent, c.seq + i), n + i));
      n += c.ops.length;
    }
    return withRule(RULE, () => E.replay(log));
  }

  /** R3：x、y 是否落在同一段落（以 L(x,y) 可見的換行切段）。 */
  private overlap(x: Change, y: Change, an: Analysis): boolean {
    const pid = pairId(x.id, y.id);
    const hit = this.pairCache.get(pid);
    if (hit !== undefined) return hit;
    const ax = this.anc.get(x.id)!, ay = this.anc.get(y.id)!;
    const L = new Set<string>();
    for (const c of ax) if (ay.has(c)) L.add(c);
    const visibleInL = (lv: number) => L.has(this.lvChange[lv]!) && !(an.deleters.get(lv) ?? []).some((d) => L.has(d));
    const nlPos: number[] = [];
    for (let i = 0; i < an.order.length; i++) {
      const lv = an.order[i]!;
      if (this.lvChar[lv] === "\n" && visibleInL(lv)) nlPos.push(i);
    }
    const segOf = (lv: number): number => {
      const p = an.posOf[lv]!;
      let lo = 0, hi = nlPos.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (nlPos[m]! < p) lo = m + 1; else hi = m; }
      return lo;
    };
    const touched = (c: Change): Set<number> => {
      const s = new Set<number>();
      const start = c.ops.length > 0 ? this.lv(unitKey(c.agent, c.seq)) : 0;
      c.ops.forEach((op, i) => {
        const u = start + i;
        if (op[1] === 0) { s.add(segOf(u)); return; }
        const t = an.delTarget.get(u)!;
        const seg = segOf(t);
        s.add(seg);
        if (this.lvChar[t] === "\n" && L.has(this.lvChange[t]!)) {
          // 被刪的換行在 L 時是否可見：只看 L 裡的刪除（x 自己的刪除不在 L 裡）
          if (!(an.deleters.get(t) ?? []).some((d) => L.has(d))) s.add(seg + 1);
        }
      });
      return s;
    };
    const tx = touched(x), ty = touched(y);
    let res = false;
    for (const s of tx) if (ty.has(s)) { res = true; break; }
    this.pairCache.set(pid, res);
    return res;
  }

  /** R5：b 比 a 晚？ */
  private later(a: Change, b: Change): boolean {
    if (this.variant === "arrivalLater") return this.arrival.get(b.id)! > this.arrival.get(a.id)!;
    if (a.at !== b.at) return b.at > a.at;
    if (a.agent !== b.agent) return b.agent > a.agent;
    return b.seq > a.seq;
  }

  derive(): Derived {
    if (this.derivedCache) return this.derivedCache;
    const an = this.analyze();
    const edits = this.order.filter((c) => c.kind !== "revert");
    // R4：已解決的配對
    const resolved = new Set<string>();
    for (const q of edits) if (q.kind === "resolve") {
      const aq = this.anc.get(q.id)!;
      for (const pid of q.resolves ?? []) {
        const [a, b] = pid.split("|") as [string, string];
        if (aq.has(a) && aq.has(b)) resolved.add(pid);
      }
    }
    const overlapping: Derived["overlapping"] = [];
    for (let i = 0; i < edits.length; i++) for (let j = i + 1; j < edits.length; j++) {
      const x = edits[i]!, y = edits[j]!;
      if (this.anc.get(x.id)!.has(y.id) || this.anc.get(y.id)!.has(x.id)) continue;
      if (!this.overlap(x, y, an)) continue;
      const [winner, loser] = this.later(x, y) ? [y, x] : [x, y];
      const id = pairId(x.id, y.id);
      overlapping.push({ id, winner: winner.id, loser: loser.id, resolved: resolved.has(id) });
    }
    const conflicts = overlapping.filter((p) => !p.resolved).map(({ id, winner, loser }) => ({ id, winner, loser }));
    conflicts.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const losers = new Set(conflicts.map((c) => c.loser));
    const reverts = this.order.filter((c) => c.kind === "revert")
      .map((c) => ({ id: c.id, target: c.reverts!, ops: c.ops }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const visibleBy: string[] = [];
    for (const lv of an.order) if (this.lvChar[lv] !== null && !an.deleters.has(lv)) visibleBy.push(this.lvChange[lv]!);
    this.derivedCache = { state: { text: an.text, conflicts, reverts }, overlapping, losers, visibleBy };
    return this.derivedCache;
  }

  /** R6：每個還沒有反向修改的輸方，產生一筆。回傳新產生的。 */
  settle(): Change[] {
    const made: Change[] = [];
    for (const x of [...this.derive().losers].sort()) {
      if ((this.revertOf.get(x) ?? []).length > 0) continue;
      const r = this.makeRevert(this.changes.get(x)!);
      this.add(r);
      made.push(r);
    }
    return made;
  }

  /** x 的逆：倒著走 x 的單位（R6）。位置在「x 剛做完、倒著撤到這一步」的版本上。 */
  private inverseOps(x: Change): PatchOp[] {
    let t = this.checkout(this.anc.get(x.id)!);
    const deleted: string[] = [];
    for (const [p, d, s] of x.ops) {
      if (d > 0) { deleted.push(t[p]!); t = t.slice(0, p) + t.slice(p + 1); }
      else { deleted.push(""); t = t.slice(0, p) + s + t.slice(p); }
    }
    const inv: PatchOp[] = [];
    for (let i = x.ops.length - 1; i >= 0; i--) {
      const [p, d, s] = x.ops[i]!;
      inv.push(d > 0 ? [p, 0, deleted[i]!] : [p, 1, ""]);
      void s;
    }
    return inv;
  }

  private makeRevert(x: Change): Change {
    const inv = this.inverseOps(x);
    const lastUnit = x.ops.length > 0 ? [unitKey(x.agent, x.seq + x.ops.length - 1)] : x.unitParents;
    if (this.variant === "localRevertId") {
      const agent = `~sys/${this.agent}`;
      const seq = this.revertCounter;
      this.revertCounter += Math.max(1, inv.length);
      return { id: unitKey(agent, seq), agent, seq, kind: "revert", at: x.at, parents: [x.id], unitParents: lastUnit, ops: inv, reverts: x.id };
    }
    const agent = REVERT_PREFIX + x.agent;
    if (this.variant === "staleRevert") {
      // 接在目前 heads 後面，位置卻照 x 當時的版本算：之後的並行修改被忽略
      const cur = this.derive().state.text;
      let len = cur.length;
      const ops: PatchOp[] = [];
      for (const [p, d, s] of inv) {
        if (d > 0) { if (p < len) { ops.push([p, 1, ""]); len--; } }
        else { ops.push([Math.min(p, len), 0, s]); len++; }
      }
      return { id: unitKey(agent, x.seq), agent, seq: x.seq, kind: "revert", at: x.at, parents: [...this.heads].sort(), unitParents: this.engineHeads(), ops, reverts: x.id };
    }
    return { id: unitKey(agent, x.seq), agent, seq: x.seq, kind: "revert", at: x.at, parents: [x.id], unitParents: lastUnit, ops: inv, reverts: x.id };
  }

  revertsOf(x: string): string[] { return this.revertOf.get(x) ?? []; }
}

export const stateKey = (s: State): string => JSON.stringify(s);
export { cgLib };
