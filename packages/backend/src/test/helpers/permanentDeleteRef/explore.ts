/**
 * 參考模型的小範圍窮舉器（第 6.5 節「怎麼產生狀態」）：從空的世界開始，走遍每一種「某台做一個本機操作」與「把某一步寫下的元素送到
 * 某台」的交錯（可以不照因果順序送；一步只送給每台一次，重複送由冪等律另外檢查），走到的每一個世界交給呼叫者檢查。
 * 「送達可能不照因果順序」是提案第 2.11 節明寫的前提：`pieces: true` 時再把一步寫下的元素拆開，一個 `LifeEvent`、一格、一筆
 * `DismissEvent` 各自送（只送一部分：改名的標題那格到了、網址代稱那格還沒；建立的事件與它的欄位分開到）。
 * 一列（`ROW`），每台的序號從 1 起，所以同一條路徑上的 `Dot` 唯一、內容一致；不同路徑上的同一個 `Dot` 可能內容不同，
 * 呼叫者只能拿**同一個世界**（或它的祖先、子孫）裡的狀態互相合併。
 * 沒有亂數：順序固定，同樣的參數每次走出同樣的世界。
 */
import {
  alive,
  dotKey,
  EMPTY,
  itemKey,
  life,
  merge,
  refRescue,
  rowStateOf,
  type State,
  stateKey,
  type Unit,
  type Val,
  type Variant,
  SPEC,
} from "./model.js";
import { applyLocal, type Device, type Step } from "./world.js";

export const ROW = "r";

/**
 * 窮舉用的動作（第 6.2 節：建立、改標題、改網址代稱、改名（同一筆寫標題與網址代稱）、放卡片、移除卡片、永久刪除，加上救回的「不要了」）。
 * `createWithSlug`：建立時同時給標題與網址代稱（一個號碼三個元素），讓「建立的兩格分開到」不需要改名也窮舉得到。
 */
export type Action =
  | "create"
  | "createWithSlug"
  | "title"
  | "slug"
  | "rename"
  | "cardPut"
  | "cardRemove"
  | "purge"
  | "dismiss";
export const REF_CARD: Unit = "child:card:a";

export interface ExploreOptions {
  readonly nodes: number;
  /** 全部台加起來最多幾個本機操作。 */
  readonly localOps: number;
  readonly actions: readonly Action[];
  readonly variant?: Variant;
  /** 一步寫下的元素拆開各自送（只送一部分）；預設整步一起送。 */
  readonly pieces?: boolean;
}

export interface Shipment {
  /** 送達的單位：整步時就是 `dot`；拆開時是 `<dot>/<第幾個元素>`。 */
  readonly key: string;
  /** 寫下它的那一台。 */
  readonly origin: string;
  readonly dot: string;
  readonly delta: State;
  /**
   * 只有永久刪除的那一份有：寫的那一台當時收到過的格（號碼＋欄位），加上它們 `saw` 裡、同一欄位的格。給 XS3 的檢查
   * （刪除只結束刪的人握有的，`properties.ts` 的 `purgeEndsOnlyHeld`）用，模型本身不讀它。
   */
  readonly heldByWriter?: ReadonlySet<string>;
}

/** 一步寫下的元素切成送達的單位：整步一份，或（`pieces`）每個元素一份。 */
function shipmentsOf(origin: string, dot: string, delta: State, pieces: boolean, held?: ReadonlySet<string>): Shipment[] {
  const parts: State[] = [
    ...[...delta.lives.values()].map((e) => rowStateOf([e], [], [])),
    ...[...delta.cells.values()].map((c) => rowStateOf([], [c], [])),
    ...[...delta.dismissals.values()].map((e) => rowStateOf([], [], [e])),
  ].sort((a, b) => (stateKey(a) < stateKey(b) ? -1 : 1));
  const extra = held ? { heldByWriter: held } : {};
  if (!pieces || parts.length <= 1) return [{ key: dot, origin, dot, delta, ...extra }];
  return parts.map((part, i) => ({ key: `${dot}/${i}`, origin, dot, delta: part, ...extra }));
}

/** 一台收到過的格（號碼＋欄位），加上它們 `saw` 裡、同一欄位的格。 */
function heldItems(w: World, i: number): Set<string> {
  const out = new Set<string>();
  for (const k of w.received[i]) {
    for (const c of w.shipments.get(k)!.delta.cells.values()) {
      out.add(itemKey(c.dot, c.unit));
      for (const d of c.saw) out.add(itemKey(d, c.unit));
    }
  }
  return out;
}

export interface World {
  readonly devices: readonly Device[];
  /** 每一個本機步驟寫下的元素，以送達的單位（`Shipment.key`）為鍵。 */
  readonly shipments: ReadonlyMap<string, Shipment>;
  /** 每台收到過（含自己寫下）的送達單位（`Shipment.key`）。 */
  readonly received: readonly ReadonlySet<string>[];
  readonly opsLeft: number;
}

export const nodeName = (i: number): string => `n${i}`;
export const stateOfDevice = (d: Device): State => d.rows.get(ROW) ?? EMPTY;

export function worldKey(w: World): string {
  return JSON.stringify([
    w.devices.map((d) => [stateKey(stateOfDevice(d)), d.next]),
    [...w.shipments.keys()].sort(),
    w.received.map((r) => [...r].sort()),
    w.opsLeft,
  ]);
}

/** 一台在一個世界裡能做的本機步驟（照前提過濾）。 */
export function localSteps(S: State, at: string, actions: readonly Action[], next: number, v: Variant): Step[] {
  const val = (suffix: string): Val => `${at}#${next}${suffix}`;
  const out: Step[] = [];
  const isAlive = alive(life(S));
  for (const a of actions) {
    if (a === "create" && !isAlive) out.push({ op: "create", at, row: ROW, fields: [["title", val("")]] });
    if (a === "createWithSlug" && !isAlive) {
      out.push({ op: "create", at, row: ROW, fields: [["title", val("t")], ["slug", val("s")]] });
    }
    if (!isAlive) continue;
    if (a === "title") out.push({ op: "write", at, row: ROW, fields: [["title", val("")]] });
    if (a === "slug") out.push({ op: "write", at, row: ROW, fields: [["slug", val("")]] });
    if (a === "rename") out.push({ op: "write", at, row: ROW, fields: [["title", val("t")], ["slug", val("s")]] });
    if (a === "cardPut") out.push({ op: "write", at, row: ROW, fields: [[REF_CARD, "placed"]] });
    if (a === "cardRemove") out.push({ op: "write", at, row: ROW, fields: [[REF_CARD, null]] });
    if (a === "purge") out.push({ op: "purge", at, row: ROW });
  }
  if (actions.includes("dismiss")) {
    for (const c of refRescue(S, v)) out.push({ op: "dismiss", at, row: ROW, cells: [{ dot: dotKey(c.dot), unit: c.unit }] });
  }
  return out;
}

export interface Transition {
  readonly kind: "local" | "deliver";
  readonly node: number;
  readonly step?: Step;
  readonly shipment?: Shipment;
  readonly before: World;
  readonly after: World;
}

/** 從一個世界走一步能到的每一個世界（順序固定）。 */
export function successors(w: World, opts: ExploreOptions): Transition[] {
  const v = opts.variant ?? SPEC;
  const out: Transition[] = [];
  for (let i = 0; i < w.devices.length; i++) {
    const at = nodeName(i);
    if (w.opsLeft > 0) {
      for (const step of localSteps(stateOfDevice(w.devices[i]), at, opts.actions, w.devices[i].next, v)) {
        if (step.op === "deliver" || step.op === "deliverStep") continue;
        const r = applyLocal(w.devices[i], at, step, v);
        const held = step.op === "purge" ? heldItems(w, i) : undefined;
        const pieces = shipmentsOf(at, r.dot, r.delta.get(ROW) ?? EMPTY, opts.pieces ?? false, held);
        const devices = w.devices.map((d, j) => (j === i ? r.device : d));
        const received = w.received.map((s, j) => (j === i ? new Set([...s, ...pieces.map((x) => x.key)]) : s));
        const shipments = new Map(w.shipments);
        for (const x of pieces) shipments.set(x.key, x);
        out.push({ kind: "local", node: i, step, before: w, after: { devices, shipments, received, opsLeft: w.opsLeft - 1 } });
      }
    }
    for (const s of [...w.shipments.values()].sort((a, b) => (a.key < b.key ? -1 : 1))) {
      if (w.received[i].has(s.key)) continue;
      const d = w.devices[i];
      const merged: Device = { rows: new Map(d.rows).set(ROW, merge(stateOfDevice(d), s.delta, v)), next: d.next };
      const devices = w.devices.map((x, j) => (j === i ? merged : x));
      const received = w.received.map((x, j) => (j === i ? new Set([...x, s.key]) : x));
      out.push({ kind: "deliver", node: i, shipment: s, before: w, after: { ...w, devices, received } });
    }
  }
  return out;
}

export function emptyExploreWorld(opts: ExploreOptions): World {
  return {
    devices: Array.from({ length: opts.nodes }, () => ({ rows: new Map(), next: 1 })),
    shipments: new Map(),
    received: Array.from({ length: opts.nodes }, () => new Set<string>()),
    opsLeft: opts.localOps,
  };
}

/**
 * 走遍每一個世界（同一個世界只走一次），每走一步呼叫 `onTransition`，每到一個新世界呼叫 `onWorld`。回傳走到的世界數。
 * `onWorld` 的第二個參數是第一次走到它時的上一個世界（起點是 `null`）。
 */
export function exploreRef(
  opts: ExploreOptions,
  hooks: { onWorld?: (w: World, parent: World | null) => void; onTransition?: (t: Transition) => void },
): number {
  const seenWorlds = new Set<string>();
  const stack: { w: World; parent: World | null }[] = [{ w: emptyExploreWorld(opts), parent: null }];
  while (stack.length > 0) {
    const { w, parent } = stack.pop()!;
    const k = worldKey(w);
    if (seenWorlds.has(k)) continue;
    seenWorlds.add(k);
    hooks.onWorld?.(w, parent);
    const next = successors(w, opts);
    for (let i = next.length - 1; i >= 0; i--) {
      hooks.onTransition?.(next[i]);
      stack.push({ w: next[i].after, parent: w });
    }
  }
  return seenWorlds.size;
}

/**
 * 每個世界的「將來」：從它走得到的每一個世界裡、每一台的狀態（含它自己的），以狀態鍵去重。性質 7b 的 `T` 從這裡取。
 * 以世界鍵記住結果，所以每個世界只算一次。
 */
export function exploreWithFutures(
  opts: ExploreOptions,
  onWorld: (w: World, futures: ReadonlyMap<string, State>) => void,
): number {
  const memo = new Map<string, ReadonlyMap<string, State>>();
  const visit = (w: World): ReadonlyMap<string, State> => {
    const k = worldKey(w);
    const hit = memo.get(k);
    if (hit) return hit;
    const fut = new Map<string, State>();
    for (const d of w.devices) {
      const S = stateOfDevice(d);
      fut.set(stateKey(S), S);
    }
    for (const t of successors(w, opts)) for (const [sk, S] of visit(t.after)) fut.set(sk, S);
    memo.set(k, fut);
    onWorld(w, fut);
    return fut;
  };
  visit(emptyExploreWorld(opts));
  return memo.size;
}
