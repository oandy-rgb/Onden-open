/**
 * 第 2.11 節「要成立的性質」1–7，寫成對參考模型的檢查。每個檢查回傳違反的說明（空陣列＝成立）。
 * 性質 5 的條件照提案寫（`(c.dot, c.unit) ∉ dismissed S`），不跟著負向對照的變形改：變形改的是模型，性質不改，所以變形該讓它變紅。
 */
import {
  type Cell,
  cellKey,
  compact,
  currentGen,
  dead,
  dismissed,
  dotKey,
  EMPTY,
  exists,
  type Frontier,
  ackedOf,
  meetFrontiers,
  refHeads,
  itemKey,
  life,
  merge,
  refPending,
  receiveWithFrontier,
  refRescue,
  seenCovers,
  SPEC,
  type State,
  stateEquals,
  stateKey,
  superseded,
  type Variant,
  view,
  rowViewKey,
} from "./model.js";
import { stateOfDevice, type Transition, type World } from "./explore.js";

/** 性質 1：`merge` 交換、結合、冪等（在 `norm` 之後的狀態上）。 */
export function joinLaws(pool: readonly State[], v: Variant = SPEC, triples = true): string[] {
  const out: string[] = [];
  for (const A of pool) {
    if (!stateEquals(merge(A, A, v), A)) out.push(`冪等：merge A A ≠ A（A=${stateKey(A)}）`);
    for (const B of pool) {
      if (!stateEquals(merge(A, B, v), merge(B, A, v))) out.push(`交換：merge A B ≠ merge B A（A=${stateKey(A)} B=${stateKey(B)}）`);
      if (!triples) continue;
      for (const C of pool) {
        if (!stateEquals(merge(merge(A, B, v), C, v), merge(A, merge(B, C, v), v))) {
          out.push(`結合：(A⊔B)⊔C ≠ A⊔(B⊔C)（A=${stateKey(A)} B=${stateKey(B)} C=${stateKey(C)}）`);
        }
      }
    }
  }
  return out;
}

/** 性質 2：每一個本機操作都是膨脹的，`merge S (op S) = op S`。 */
export function inflates(before: State, after: State, v: Variant = SPEC): string[] {
  return stateEquals(merge(before, after, v), after) ? [] : [`膨脹：merge S (op S) ≠ op S（S=${stateKey(before)}）`];
}

/** 一台收到過的步驟全部合起來（從空的開始、照固定順序）。 */
export function stateFromReceived(w: World, i: number, v: Variant = SPEC): State {
  let S = EMPTY;
  for (const d of [...w.received[i]].sort()) S = merge(S, w.shipments.get(d)!.delta, v);
  return S;
}

/** 性質 3：收到同一組 `Dot` 的兩台狀態相同；每台的狀態只取決於它收到過哪些（不論順序）。 */
export function convergence(w: World, v: Variant = SPEC): string[] {
  const out: string[] = [];
  w.devices.forEach((d, i) => {
    if (!stateEquals(stateOfDevice(d), stateFromReceived(w, i, v))) out.push(`收斂：n${i} 的狀態和它收到過的全部合起來不同`);
  });
  for (let i = 0; i < w.devices.length; i++) {
    for (let j = i + 1; j < w.devices.length; j++) {
      const same = [...w.received[i]].sort().join() === [...w.received[j]].sort().join();
      if (same && !stateEquals(stateOfDevice(w.devices[i]), stateOfDevice(w.devices[j]))) {
        out.push(`收斂：n${i}、n${j} 收到同一組卻不同`);
      }
    }
  }
  return out;
}

/** 性質 4：`c.gen < currentGen S → c ∉ heads S u`（任何 `u`）。`known` 是要檢查的格子（含已被去掉的）。 */
export function oldGenNotHead(S: State, known: Iterable<Cell>, v: Variant = SPEC): string[] {
  const out: string[] = [];
  const g = currentGen(S);
  for (const c of known) {
    if (c.gen >= g) continue;
    if (refHeads(S, c.unit, v).some((h) => cellKey(h) === cellKey(c))) out.push(`舊一代：${dotKey(c.dot)} 是第 ${g} 代的頭`);
  }
  return out;
}

/**
 * 性質 5：`(c.dot, c.unit) ∈ seen S c.gen → c` 不在任何檢視裡；`(c.dot, c.unit) ∉ seen S c.gen ∧ (c.dot, c.unit) ∉ dismissed S ∧ dead S c.gen ∧
 * ¬ superseded S c → c ∈ rescue S`。`known` 是這台收到過的每一格（model.ts 檔頭第 7 點）。
 */
export function seenGoneUnseenRescued(S: State, known: Iterable<Cell>, v: Variant = SPEC): string[] {
  const out: string[] = [];
  const inViews = new Set(
    [...refRescue(S, v), ...refPending(S, v), ...[...S.cells.values()].flatMap((c) => refHeads(S, c.unit, v))].map(cellKey),
  );
  const res = new Set(refRescue(S, v).map(cellKey));
  const ds = dismissed(S);
  for (const c of known) {
    const k = dotKey(c.dot);
    if (seenCovers(S, c, v)) {
      if (inViews.has(cellKey(c))) out.push(`看過的：${k} ${c.unit} 還在檢視裡`);
    } else if (!ds.has(itemKey(c.dot, c.unit)) && dead(S, c.gen) && !superseded(S, c) && !res.has(cellKey(c))) {
      out.push(`沒看過的：${k} ${c.unit} 沒進救回清單（默默不見）`);
    }
  }
  return out;
}

/**
 * XS3（docs/architecture/proposals/sync-exchange-properties-2026-12-01.md：只能結束刪的人握有的）：這台收到過的一格，若被它那一代的刪除結束
 * （`seenCovers`），這台收到的那一代的刪除裡，至少一筆的寫的那一台當時握有這一格（收到過它，或收到過同一欄位、`saw` 含它的格）。
 * 性質 5 相信 `seen` 本身，所以 `seen` 多說時（負向對照第 10 條）只有在被結束的格取代過別的格時才看得到；這一條直接問。
 */
export function purgeEndsOnlyHeld(w: World, i: number, v: Variant = SPEC): string[] {
  const out: string[] = [];
  const S = stateOfDevice(w.devices[i]);
  const purges = [...w.received[i]].map((k) => w.shipments.get(k)!).filter((s) => s.heldByWriter);
  for (const c of receivedCells(w, i)) {
    if (!dead(S, c.gen) || !seenCovers(S, c, v)) continue;
    const ok = purges.some(
      (s) => [...s.delta.lives.values()].some((e) => e.life === 2 * c.gen) && s.heldByWriter!.has(itemKey(c.dot, c.unit)),
    );
    if (!ok) out.push(`沒握有卻被結束：${dotKey(c.dot)} ${c.unit}`);
  }
  return out;
}

/**
 * 性質 6（與 XS8 代數只增）：一台的一步之後，代數不變小；`dead S g` 之後 `exists` 再為真，只能是因為某個 `create` 的
 * `LifeEvent` 的 `life > 2g`。
 */
export function noResurrection(before: State, after: State): string[] {
  const out: string[] = [];
  if (life(after) < life(before)) out.push(`代數變小：${life(before)} → ${life(after)}`);
  if (exists(after)) {
    for (let g = 1; 2 * g <= life(before); g++) {
      if (!dead(before, g)) continue;
      const remade = [...after.lives.values()].some((e) => e.life % 2 === 1 && e.life > 2 * g);
      if (!remade) out.push(`復活：第 ${g} 代死了之後又存在，卻沒有代數大於 ${2 * g} 的建立`);
    }
  }
  return out;
}

/** 收到過的每一格（性質 4、5 的 `known`）。 */
export function receivedCells(w: World, i: number): Cell[] {
  return [...w.received[i]].flatMap((d) => [...w.shipments.get(d)!.delta.cells.values()]);
}

/** 第 i 台收到過（含自己寫下）的元素：每個送達單位一份。這台自己知道的，不含別台或還在路上的。 */
export function receivedElements(w: World, i: number): State[] {
  return [...w.received[i]].sort().map((k) => w.shipments.get(k)!.delta);
}

/**
 * 一個世界的穩定邊界 `F`：每個來源，每一台**自己算出的** `acked`（`model.ts` 的 `ackedOf`：號碼的元素收齊才算握有，第 2.8 節）
 * 的最小值（第 2.12 節第 2 點）。不看「全世界一共送了這個號碼幾份」：那是裝置算不出來的，用它會掩蓋 `acked` 算錯（負向對照第 12 條）。
 */
export function stableFrontier(w: World, v: Variant = SPEC): Frontier {
  return meetFrontiers(w.devices.map((_, i) => ackedOf(receivedElements(w, i), v)));
}

/**
 * 性質 7a、7b：`F` 對這個世界的每一台穩定；`futures` 是任何一台將來的狀態。
 * 7a：`view (receive F S T) = view (merge S T)`；7b：`view (receive F (compact F S) T) = view (merge S T)`。
 */
export function compactionKeepsViews(
  w: World,
  futures: Iterable<State>,
  v: Variant = SPEC,
): string[] {
  const out: string[] = [];
  const F = stableFrontier(w, v);
  if (F.size === 0) return out;
  const fut = [...futures];
  w.devices.forEach((d, i) => {
    const S = stateOfDevice(d);
    const C = compact(F, S, v);
    for (const T of fut) {
      const want = rowViewKey(view(merge(S, T, v), v));
      if (rowViewKey(view(receiveWithFrontier(F, S, T, v), v)) !== want) out.push(`7a：n${i} 沒壓實時 receive 的檢視不同`);
      if (rowViewKey(view(receiveWithFrontier(F, C, T, v), v)) !== want) {
        out.push(`7b：n${i} 壓實後收件的檢視不同（F=${JSON.stringify([...F])}，T=${stateKey(T)}）`);
      }
    }
  });
  return out;
}

/**
 * 性質 7c：同一個 `F` 壓實過的狀態之間用 `receive` 收件，仍然交換、結合、冪等。`on: "state"` 比狀態本身（提案的字面、Lean 的寫法），
 * `on: "view"` 只比檢視。
 */
export function compactedReceiveLaws(w: World, v: Variant = SPEC, on: "state" | "view" = "state"): string[] {
  const out: string[] = [];
  const F = stableFrontier(w, v);
  const pool = w.devices.map((d) => compact(F, stateOfDevice(d), v));
  const r = (a: State, b: State): State => receiveWithFrontier(F, a, b, v);
  const same = (a: State, b: State): boolean => (on === "state" ? stateEquals(a, b) : rowViewKey(view(a, v)) === rowViewKey(view(b, v)));
  const where = `F=${JSON.stringify([...F])}`;
  for (const A of pool) {
    if (!same(r(A, A), A)) out.push(`7c 冪等（${where}，A=${stateKey(A)}）`);
    for (const B of pool) {
      if (!same(r(A, B), r(B, A))) out.push(`7c 交換（${where}，A=${stateKey(A)}，B=${stateKey(B)}）`);
      for (const C of pool) if (!same(r(r(A, B), C), r(A, r(B, C)))) out.push(`7c 結合（${where}）`);
    }
  }
  return out;
}

/** 一步的檢查（性質 2、6）。 */
export function transitionChecks(t: Transition, v: Variant = SPEC): string[] {
  const before = stateOfDevice(t.before.devices[t.node]);
  const after = stateOfDevice(t.after.devices[t.node]);
  return [...(t.kind === "local" ? inflates(before, after, v) : []), ...noResurrection(before, after)];
}
