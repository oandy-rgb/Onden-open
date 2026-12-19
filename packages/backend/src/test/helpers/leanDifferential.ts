// 隨機對拍的共用框架：同一串「一列、幾台」的操作，交給三方各算一次，比每一台的檢視。
//
//   實作      spine/stampedMerge/store.ts 的純函式（createRow、writeField、deleteRow、dismiss、recover、mergeStore；檢視 rowOf、rescue、pending）。
//             改名（`writes`）是同一個標記對每個欄位各 writeField 一次（stampedSim 的改名同一個寫法）。
//             `saw`、刪除的 `seen`、按掉的 `items` 都是「每個來源一個最大序號」（unit.ts `Saw`）。
//   參考模型  test/helpers/permanentDeleteRef/model.ts：提案第 2.11 節逐字翻成 TypeScript，`saw` 等是精確的點集合。
//             `SPEC`＝提案現行版（`seen` 記號碼＋欄位）；`OLD_SEEN`＝2026-12-04 以前的版本（`seen` 只記號碼），只當反例對照。
//   Lean      formal/lean 的執行檔 `onden-model`：照提案現行版（`seen` 記號碼＋欄位），每一步是已證的部分送達系統
//             （Onden/Partial.lean）的一步，見 formal/lean/README.md。
//
// 三方的對應（提案第 2.11 節最後那張「模型與實作不同的地方」表）：
//   - 建立的欄位值在實作裡放在 `*` 那一格裡一起送；模型裡是和生命事件同號碼的幾格。所以「送 `*` 的某一筆」＝模型送那個生命事件與同號碼的格。
//   - 「存成新筆記」（recover）：實作用一個標記建另一列並按掉這一列；Lean 的 `recover` 在這一列加的和 `dismiss` 相同；參考模型的 `refRecover`
//     用兩個號碼，這裡改用 `refDismiss`（同一個號碼），這一列的結果相同，序號才對得上。另一列不比。
//   - 只送一部分（`deliverPart`）：送的是來源「收到過的」元素裡選出的那幾個（模型的系統版：一台的狀態＝它收到過的全部正規化）。
//     實作只能送它還握有的；產生器只從實作來源握有的元素裡選，模型那邊照同一組（號碼、欄位）從收到過的裡挑，所以被來源正規化掉的建立欄位值也跟著 `*` 走，和實作一樣。
//   - 顯示哪一個頭（標記最大的）不比，只比頭的集合（模型沒有時鐘）。
//
// 只比一列（table `t`、row `r`）。壓實（第 2.12 節）不在這裡：實作的純函式與 Lean 執行檔都還沒有。

import { execFileSync } from "node:child_process";
import fc from "fast-check";
import {
  type Cell as RefCell,
  type Dot as RefDot,
  type State as RefState,
  type Variant,
  EMPTY,
  PreconditionError,
  SPEC,
  VALUELESS,
  create as refCreate,
  dotKey,
  merge as refMerge,
  purge as refPurge,
  refDismiss,
  refRescue,
  rowStateOf,
  view as refView,
  writeCell as refWrite,
  writeUnits as refWriteUnits,
} from "./permanentDeleteRef/model.js";
import { ROW } from "./permanentDeleteRef/explore.js";
import { type Stamp, type Unit as ImplUnit, canonical as canonicalOf } from "../../spine/stampedMerge/unit.js";
import {
  type FieldCell,
  type Store,
  DISMISSED,
  STAR,
  addressKey,
  createRow,
  deleteRow,
  dismiss as implDismiss,
  mergeStore,
  parseAddress,
  pending as implPending,
  recover as implRecover,
  rescue as implRescue,
  rowLife,
  rowOf,
  writeField,
} from "../../spine/stampedMerge/store.js";
import { generationOf, isAlive } from "../../spine/stampedMerge/life.js";

export const TABLE = "t";
/** 比的那一列（和參考模型的窮舉用同一個 id）。 */
export { ROW };

/** 一個元素的名字：哪一號寫的、哪一格。`*` 是生命事件（連同建立的欄位值），`*dismissed` 是一筆按掉。 */
export type Item = { origin: string; seq: number; unit: string };
export type CellRef = { origin: string; seq: number; unit: string };

/** 三方共用的步驟（也是 Lean 執行檔的輸入格式，見 formal/lean/Main.lean 檔頭）。 */
export type Step =
  | { op: "create"; at: string; fields: [string, string][] }
  | { op: "write"; at: string; unit: string; val: string }
  /** 一筆交易寫好幾個欄位（同一個號碼好幾格，例如改名；Lean 的 `writesN`、`PStep.writes`）。 */
  | { op: "writes"; at: string; fields: [string, string][] }
  /** 清空一個欄位（墓碑）：一筆普通寫入。 */
  | { op: "clear"; at: string; unit: string }
  | { op: "purge"; at: string }
  | { op: "dismiss" | "recover"; at: string; cells: CellRef[] }
  | { op: "deliver"; from: string; to: string }
  | { op: "deliverPart"; from: string; to: string; items: Item[] }
  /** 送挑出的欄位格的**沒有值的副本**（實作 `unit.ts` `valueless`；Lean 的 `Sys.deliverKept`）。只挑欄位，不挑 `*`、`*dismissed`。 */
  | { op: "deliverKept"; from: string; to: string; items: Item[] };

/** 每一台的檢視，三方都換成這個形狀再比。格子寫成 `欄位|來源:序號|代=值`，頭寫成 `來源:序號=值`，都排序。 */
export type View = { life: number; exists: boolean; currentGen: number; heads: Record<string, string[]>; rescue: string[]; pending: string[] };
export type Views = Record<string, View>;
/** 一方跑完的結果：檢視，或在哪一步拒絕（前提不成立）。 */
export type Outcome = { views: Views } | { error: string };

const EMPTY_VIEW: View = { life: 0, exists: false, currentGen: 0, heads: {}, rescue: [], pending: [] };
const cellText = (unit: string, origin: string, seq: number, gen: number, val: unknown): string => `${unit}|${origin}:${seq}|${gen}=${String(val)}`;
const sortHeads = (h: Record<string, string[]>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(h).filter(([, v]) => v.length).sort(([a], [b]) => (a < b ? -1 : 1)).map(([u, v]) => [u, [...v].sort()]));

/** 每台從 1 起、每個本機操作加一的序號；時鐘全域遞增（只給實作的 `compareStamps`，不影響比的內容）。 */
class Clock {
  private next = new Map<string, number>();
  private wall = 1_700_000_000_000;
  seq(n: string): number { return this.next.get(n) ?? 1; }
  stamp(n: string): Stamp {
    const seq = this.seq(n);
    this.next.set(n, seq + 1);
    this.wall += 1;
    return { origin: n, seq, wall: this.wall, counter: 0, author: null, device: null };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 實作

/** 實作這一台握有的這一列的每一個元素（產生器從這裡挑 `deliverPart` 的元素）。 */
export function implItems(store: Store): Item[] {
  const out: Item[] = [];
  for (const [key, unit] of store) {
    const a = parseAddress(key);
    if (a.table !== TABLE || a.row !== ROW) continue;
    for (const c of unit) out.push({ origin: c.stamp.origin, seq: c.stamp.seq, unit: a.field });
  }
  return out.sort((x, y) => (`${x.unit}|${x.origin}:${x.seq}` < `${y.unit}|${y.origin}:${y.seq}` ? -1 : 1));
}
const itemName = (i: Item): string => `${i.origin}:${i.seq}|${i.unit}`;

/** 只留 `items` 列的元素（實作的格式：每個欄位一個 Unit）。 */
export function pickImpl(store: Store, items: readonly Item[]): Store {
  const want = new Set(items.map(itemName));
  const out = new Map<string, ImplUnit>();
  for (const [key, unit] of store) {
    const a = parseAddress(key);
    if (a.table !== TABLE || a.row !== ROW) continue;
    const kept = unit.filter((c) => want.has(`${c.stamp.origin}:${c.stamp.seq}|${a.field}`));
    if (kept.length) out.set(key, kept);
  }
  return out;
}

/** 沒有值的副本（墓碑本來就說了它寫的是什麼，照實作的閘門不做成無值副本：`unit.ts` `rejectReason`）。 */
export function deliveryPiece(store: Store, step: Extract<Step, { from: string }>): Store {
  if (step.op === "deliver") return store;
  const picked = pickImpl(store, step.items);
  return step.op === "deliverKept" ? withoutValues(picked) : picked;
}

function withoutValues(store: Store): Store {
  const out = new Map<string, ImplUnit>();
  for (const [key, unit] of store) {
    const a = parseAddress(key);
    if (a.field === STAR || a.field === DISMISSED) { out.set(key, unit); continue; }
    out.set(key, unit.map((c) => (c.deleted ? c : { ...c, value: null, valueless: true as const })));
  }
  return out;
}

/** 檢視裡沒有值的副本印 `KEPT_TEXT`、清空印 `null`：兩者分開，三方才不會把「清空的格做成沒有值的副本」看成一樣。 */
export const KEPT_TEXT = "?";
const implVal = (c: { value: unknown; valueless?: true }): string => (c.valueless ? KEPT_TEXT : String(c.value));

export function implView(store: Store): View {
  const life = rowLife(store, TABLE, ROW);
  const heads: Record<string, string[]> = {};
  for (const [u, cells] of rowOf(store, TABLE, ROW).fields) heads[u] = cells.map((c) => `${c.stamp.origin}:${c.stamp.seq}=${implVal(c)}`);
  const list = (xs: FieldCell[]) => xs.map(({ field, cell }) => cellText(field, cell.stamp.origin, cell.stamp.seq, cell.gen ?? 1, implVal(cell))).sort();
  return { life, exists: isAlive(life), currentGen: generationOf(life), heads: sortHeads(heads), rescue: list(implRescue(store, TABLE, ROW)), pending: list(implPending(store, TABLE, ROW)) };
}

/** 實作一步一步做（產生器也用它決定下一步做得到什麼）。 */
export class ImplWorld {
  readonly stores = new Map<string, Store>();
  private clock = new Clock();
  private copies = 0;
  get(n: string): Store { return this.stores.get(n) ?? new Map(); }
  life(n: string): number { return rowLife(this.get(n), TABLE, ROW); }
  rescueOf(n: string): FieldCell[] { return implRescue(this.get(n), TABLE, ROW); }
  apply(s: Step): void {
    const a = { table: TABLE, row: ROW };
    switch (s.op) {
      case "create": this.stores.set(s.at, createRow(this.get(s.at), a, this.clock.stamp(s.at), Object.fromEntries(s.fields))); break;
      case "write": this.stores.set(s.at, writeField(this.get(s.at), { ...a, field: s.unit }, this.clock.stamp(s.at), { value: s.val })); break;
      case "writes": {
        // 同一個標記寫每一格（stampedSim 的改名同一個寫法）：每一格的 `saw` 只看自己那個欄位，所以先寫哪一格都一樣
        const st = this.clock.stamp(s.at);
        this.stores.set(s.at, s.fields.reduce((store, [u, v]) => writeField(store, { ...a, field: u }, st, { value: v }), this.get(s.at)));
        break;
      }
      case "clear": this.stores.set(s.at, writeField(this.get(s.at), { ...a, field: s.unit }, this.clock.stamp(s.at), { deleted: true })); break;
      case "purge": this.stores.set(s.at, deleteRow(this.get(s.at), a, this.clock.stamp(s.at))); break;
      case "dismiss":
      case "recover": {
        const want = new Set(s.cells.map((c) => `${c.origin}:${c.seq}|${c.unit}`));
        const chosen = this.rescueOf(s.at).filter(({ field, cell }) => want.has(`${cell.stamp.origin}:${cell.stamp.seq}|${field}`));
        const st = this.clock.stamp(s.at);
        this.stores.set(s.at, s.op === "dismiss" ? implDismiss(this.get(s.at), a, st, chosen) : implRecover(this.get(s.at), a, st, chosen, { table: TABLE, row: `copy${++this.copies}` }));
        break;
      }
      case "deliver":
      case "deliverPart":
      case "deliverKept": {
        const incoming = deliveryPiece(this.get(s.from), s);
        const r = mergeStore(this.get(s.to), incoming);
        if (r.rejected.length || r.deferred.length) throw new Error(`實作拒收或延後了送達：${JSON.stringify(r.rejected)}`);
        this.stores.set(s.to, r.store);
        break;
      }
    }
  }
}

export function runImpl(steps: readonly Step[], nodes: readonly string[]): { views: Views; world: ImplWorld } {
  const w = new ImplWorld();
  for (const s of steps) w.apply(s);
  return { views: Object.fromEntries(nodes.map((n) => [n, implView(w.get(n))])), world: w };
}

// ---------------------------------------------------------------------------------------------------------------------
// 參考模型（精確的點集合）

/** 2026-12-04 以前的提案（`seen` 只記號碼）。只當反例對照：部分送達下它會讓刪的人沒收到的格默默不見
 * （提案第 6.6 節第四則；Lean 的 `dot_seen_loses_unseen`）。 */
export const OLD_SEEN: Variant = { ...SPEC, seenBy: "dot" };

const union = (a: RefState, b: RefState): RefState => rowStateOf([...a.lives.values(), ...b.lives.values()], [...a.cells.values(), ...b.cells.values()], [...a.dismissals.values(), ...b.dismissals.values()]);
function pickRef(S: RefState, items: readonly Item[]): RefState {
  const want = new Set(items.map(itemName));
  const has = (d: RefDot, u: string) => want.has(`${d.origin}:${d.seq}|${u}`);
  return rowStateOf(
    [...S.lives.values()].filter((e) => has(e.dot, STAR)),
    [...S.cells.values()].filter((c) => has(c.dot, c.unit) || has(c.dot, STAR)),
    [...S.dismissals.values()].filter((e) => has(e.dot, DISMISSED)),
  );
}

/** 清空在參考模型裡的值（印成 `null`，和實作的墓碑一樣）。 */
const CLEARED = "null";
/** 參考模型的「沒有值的副本」：欄位格的值換成 `VALUELESS`（清空的格不做，和實作一樣）。 */
function keptRef(S: RefState): RefState {
  return rowStateOf([], [...S.cells.values()].map((c) => (c.val === CLEARED ? c : { ...c, val: VALUELESS })), []);
}
const shownVal = (val: unknown): string => (val === VALUELESS ? KEPT_TEXT : String(val));

export function refViewOf(S: RefState, v: Variant): View {
  const r = refView(S, v);
  const at = (dot: string) => dot.replace("#", ":");
  const heads: Record<string, string[]> = {};
  for (const [u, hs] of Object.entries(r.heads)) heads[u] = hs.map((h) => `${at(h.dot)}=${shownVal(h.val)}`);
  const list = (xs: readonly { dot: string; unit: string; gen: number; val: unknown }[]) => xs.map((c) => `${c.unit}|${at(c.dot)}|${c.gen}=${shownVal(c.val)}`).sort();
  return { life: r.life, exists: r.exists, currentGen: r.currentGen, heads: sortHeads(heads), rescue: list(r.rescue), pending: list(r.pending) };
}

/** 參考模型一步一步做。每台記兩份：狀態（已正規化）與收到過的元素（`deliverPart` 從這裡挑）。 */
export class RefWorld {
  readonly states = new Map<string, RefState>();
  readonly received = new Map<string, RefState>();
  private clock = new Clock();
  constructor(readonly variant: Variant) {}
  get(n: string): RefState { return this.states.get(n) ?? EMPTY; }
  private got(n: string): RefState { return this.received.get(n) ?? EMPTY; }
  private local(n: string, mk: (S: RefState, dot: RefDot) => RefState): void {
    const S = this.get(n);
    const after = mk(S, { origin: n, seq: this.clock.stamp(n).seq });
    this.states.set(n, after);
    this.received.set(n, union(this.got(n), after));
  }
  apply(s: Step): void {
    const v = this.variant;
    switch (s.op) {
      case "create": return this.local(s.at, (S, d) => refCreate(S, d, s.fields, v));
      case "write": return this.local(s.at, (S, d) => refWrite(S, d, s.unit, s.val, v));
      case "writes": return this.local(s.at, (S, d) => refWriteUnits(S, d, s.fields, v));
      // 清空在參考模型裡是寫一個值：三方都把墓碑印成 `null`，產生器的值是 `v1`、`v2`…，撞不到
      case "clear": return this.local(s.at, (S, d) => refWrite(S, d, s.unit, CLEARED, v));
      case "purge": return this.local(s.at, (S, d) => refPurge(S, d, v));
      case "dismiss":
      case "recover":
        return this.local(s.at, (S, d) => {
          const r = refRescue(S, v);
          const D: RefCell[] = s.cells.map((c) => {
            const hit = r.find((x) => x.dot.origin === c.origin && x.dot.seq === c.seq && x.unit === c.unit);
            if (!hit) throw new PreconditionError(`${s.op}：${c.origin}:${c.seq} 的 ${c.unit} 不在 ${s.at} 的救回清單裡`);
            return hit;
          });
          return refDismiss(S, d, D, v);
        });
      case "deliver":
      case "deliverPart":
      case "deliverKept": {
        const incoming = s.op === "deliver" ? this.got(s.from) : s.op === "deliverPart" ? pickRef(this.got(s.from), s.items) : keptRef(pickRef(this.got(s.from), s.items));
        this.states.set(s.to, refMerge(this.get(s.to), incoming, v));
        this.received.set(s.to, union(this.got(s.to), incoming));
        return;
      }
    }
  }
}

export function runRef(steps: readonly Step[], nodes: readonly string[], variant: Variant): Outcome & { world?: RefWorld } {
  const w = new RefWorld(variant);
  try {
    for (const s of steps) w.apply(s);
  } catch (e) {
    if (e instanceof PreconditionError) return { error: e.message };
    throw e;
  }
  return { views: Object.fromEntries(nodes.map((n) => [n, refViewOf(w.get(n), variant)])), world: w };
}

// ---------------------------------------------------------------------------------------------------------------------
// Lean

type LeanCell = { origin: string; seq: number; unit: string; gen: number; val: string };
type LeanDevice = { life: number; exists: boolean; currentGen: number; heads: Record<string, { origin: string; seq: number; val: string }[]>; rescue: LeanCell[]; pending: LeanCell[] };
type LeanResult = { devices?: Record<string, LeanDevice>; error?: string };

function leanViews(r: LeanResult, nodes: readonly string[]): Outcome {
  if (r.error !== undefined || !r.devices) return { error: r.error ?? "沒有輸出" };
  const out: Views = {};
  for (const n of nodes) {
    const d = r.devices[n];
    if (!d) { out[n] = EMPTY_VIEW; continue; }
    const heads: Record<string, string[]> = {};
    for (const [u, hs] of Object.entries(d.heads)) heads[u] = hs.map((h) => `${h.origin}:${h.seq}=${h.val}`);
    const list = (xs: LeanCell[]) => xs.map((c) => cellText(c.unit, c.origin, c.seq, c.gen, c.val)).sort();
    out[n] = { life: d.life, exists: d.exists, currentGen: d.currentGen, heads: sortHeads(heads), rescue: list(d.rescue), pending: list(d.pending) };
  }
  return { views: out };
}

/** 一次把很多組步驟交給執行檔（`batch`，見 Main.lean 檔頭），省下每組開一次行程。`timeoutMs`：超過就丟出錯誤（擋執行檔變慢）。 */
export function runLeanBatch(binary: string, scenarios: readonly (readonly Step[])[], nodes: readonly string[], timeoutMs?: number): Outcome[] {
  const text = execFileSync(binary, [], { input: JSON.stringify({ batch: scenarios.map((steps) => ({ steps })) }), encoding: "utf8", maxBuffer: 1 << 28, timeout: timeoutMs });
  const parsed = JSON.parse(text) as { results?: LeanResult[]; error?: string };
  if (!parsed.results) throw new Error(`Lean 執行檔沒有回 results：${parsed.error ?? text.slice(0, 200)}`);
  return parsed.results.map((r) => leanViews(r, nodes));
}

// ---------------------------------------------------------------------------------------------------------------------
// 產生器：抽象的「意圖」（縮小時好縮），由實作的當下狀態解成做得到的步驟

export type Mode = {
  /** 欄位。 */
  units: readonly string[];
  /** 會不會只送一部分（元素的任意子集合、任意先後）。 */
  partial: boolean;
  /** 會不會有一筆交易寫每一個欄位（`writes`，改名）；要兩個以上的欄位。 */
  writes?: boolean;
  nodes: readonly string[];
};
type Intent = { kind: number; a: number; b: number; x: number; mask: number };
export const intentsArb = (maxLength: number, minLength = 4): fc.Arbitrary<Intent[]> =>
  fc.array(fc.record({ kind: fc.integer({ min: 0, max: 99 }), a: fc.nat(7), b: fc.nat(7), x: fc.nat(1 << 20), mask: fc.nat((1 << 20) - 1) }), { minLength, maxLength });

/** 把意圖解成步驟，每個意圖都成為一步：這一列不存在時改這一列的意圖就是建立；救回清單是空的時按掉的意圖改成送達。
 *  值每次不同，免得「寫同一個值」在實作裡是不寫。 */
export function stepsOf(intents: readonly Intent[], mode: Mode): Step[] {
  const w = new ImplWorld();
  const steps: Step[] = [];
  let vals = 0;
  const N = mode.nodes;
  const take = (s: Step) => { w.apply(s); steps.push(s); };
  for (const it of intents) {
    const at = N[it.a % N.length]!;
    const to = N[(it.a + 1 + (it.b % (N.length - 1))) % N.length]!;
    const k = it.kind, alive = isAlive(w.life(at));
    // 0–49 本機改這一列：這一列在這台不存在時建立（含刪除之後重建），存在時 0–39 寫入、40–49 永久刪除
    if (k < 50 && !alive) {
      take({ op: "create", at, fields: mode.units.filter((_, i) => i === 0 || (it.mask >> i) & 1).map((u) => [u, `v${++vals}`]) });
      continue;
    }
    if (k < 50) {
      const unit = mode.units[it.x % mode.units.length]!;
      // 32–39 清空（那一欄現在只有一個頭而且已經是空的，實作不寫，改成寫一個值）
      const clear = k >= 32 && k < 40 && !alreadyCleared(w.get(at), unit);
      if (k < 32 && mode.writes && mode.units.length > 1 && it.x % 4 === 1) take({ op: "writes", at, fields: mode.units.map((u) => [u, `v${++vals}`]) });
      else take(k < 40 ? (clear ? { op: "clear", at, unit } : { op: "write", at, unit, val: `v${++vals}` }) : { op: "purge", at });
      continue;
    }
    // 50–79 在救回清單裡按掉或存成新筆記（清單是空的就改成送達）；80–99 送達
    const list = k < 80 ? w.rescueOf(at) : [];
    if (list.length) {
      let chosen = list.filter((_, i) => (it.mask >> i) & 1);
      if (!chosen.length) chosen = [list[it.x % list.length]!];
      take({ op: it.x % 3 === 0 ? "recover" : "dismiss", at, cells: chosen.map(({ field, cell }) => ({ origin: cell.stamp.origin, seq: cell.stamp.seq, unit: field })) });
      continue;
    }
    const items = mode.partial && it.x % 2 === 0 ? implItems(w.get(at)) : [];
    // 只送一部分的送達裡，約三分之一改送欄位格的沒有值的副本
    const kept = it.x % 3 === 1 ? items.filter((i) => i.unit !== STAR && i.unit !== DISMISSED) : [];
    if (kept.length) {
      let chosen = kept.filter((_, i) => (it.mask >> i) & 1);
      if (!chosen.length) chosen = [kept[it.x % kept.length]!];
      take({ op: "deliverKept", from: at, to, items: chosen });
    } else if (items.length) {
      let chosen = items.filter((_, i) => (it.mask >> i) & 1);
      if (!chosen.length) chosen = [items[it.x % items.length]!];
      take({ op: "deliverPart", from: at, to, items: chosen });
    } else {
      take({ op: "deliver", from: at, to });
    }
  }
  return steps;
}

/** 這一欄在這一台只有一個頭、而且是空的（再清空一次實作不寫）。 */
function alreadyCleared(store: Store, unit: string): boolean {
  const heads = rowOf(store, TABLE, ROW).fields.get(unit);
  return !!heads && heads.length === 1 && heads[0]!.deleted;
}

/** 一台收到過的元素（參考模型的 `received`），寫成排好的名字：兩台收到的集合相同，這個字串就相同。 */
const receivedText = (S: RefState): string => JSON.stringify([[...S.lives.keys()].sort(), [...S.cells.keys()].sort(), [...S.dismissals.keys()].sort()]);
/** 實作這一台存的這一列，照存的樣子（每個欄位的頭與順序：第一個頭是資料庫的 sync_stamps 那一列）寫成一串字。 */
const storedRowText = (store: Store): string =>
  canonicalOf([...store].filter(([k]) => { const a = parseAddress(k); return a.table === TABLE && a.row === ROW; }).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));

/**
 * Lean 的收斂（`Onden.convergence`、`Onden.partial_convergence`：收到同一組元素的兩台狀態相同）在實作存的樣子上：收到過同一組元素的兩台，
 * 實作的純函式存的這一列（每個欄位的頭與它們的順序）一字不差。檢視相同還不夠：頭的順序決定資料庫存哪一列（dbUnits.ts storeUnit），
 * 順序不同的兩台在資料庫裡就是兩種存法。資料庫那一層的同一件事：helpers/stampedDbVsModel.ts sameStoredFormWhereModelsAgree、
 * helpers/canonicalStore.ts。回傳第一對不一樣的兩台（都一樣時是 null）。
 */
export function storedFormDifference(impl: ImplWorld, ref: RefWorld, nodes: readonly string[]): string | null {
  for (const [i, x] of nodes.entries()) for (const y of nodes.slice(i + 1)) {
    if (receivedText(ref.received.get(x) ?? EMPTY) !== receivedText(ref.received.get(y) ?? EMPTY)) continue;
    const [sx, sy] = [storedRowText(impl.get(x)), storedRowText(impl.get(y))];
    if (sx !== sy) return `${x} 與 ${y} 收到同一組元素，實作存的這一列卻不同：${sx} ≠ ${sy}`;
  }
  return null;
}

/** 兩份結果第一個不同的地方（相同時是 null）。 */
export function firstViewDifference(a: Outcome, b: Outcome): string | null {
  if ("error" in a || "error" in b) {
    const ea = "error" in a ? a.error : null, eb = "error" in b ? b.error : null;
    return (ea === null) === (eb === null) ? null : `一方拒絕：${ea ?? eb}`;
  }
  for (const n of Object.keys(a.views)) {
    const x = a.views[n]!, y = b.views[n] ?? EMPTY_VIEW;
    for (const k of Object.keys(x) as (keyof View)[]) if (JSON.stringify(x[k]) !== JSON.stringify(y[k])) return `${n} 的 ${k}：${JSON.stringify(x[k])} ≠ ${JSON.stringify(y[k])}`;
  }
  return null;
}
