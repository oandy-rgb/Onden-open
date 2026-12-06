/**
 * 參考模型的對外入口：**給一組操作（台、列、寫入／purge／重建／dismiss／recover、送達順序）→ 每台的檢視**。
 * 模型本身（第 2.11、2.12 節逐字翻譯、提案沒寫清楚的地方）在 `model.ts` 的檔頭。只給測試用。
 *
 * 用法（差分測試不必讀模型內部）：
 *
 * ```ts
 * import { runScenario } from "<相對路徑>/test/helpers/permanentDeleteRef/world.js";
 * const out = runScenario([
 *   { op: "create", at: "n0", row: "a", fields: [["title", "x"]] }, // 步驟 0
 *   { op: "write", at: "n0", row: "a", fields: [["slug", "s"]] },    // 步驟 1：一個 Dot，可以寫好幾格
 *   { op: "purge", at: "n0", row: "a" },                             // 步驟 2
 *   { op: "deliverStep", step: 0, to: "n1" },                        // 只送步驟 0 寫下的元素（可以不照因果順序）
 *   { op: "deliverStep", step: 1, to: "n2", only: { units: ["slug"] } }, // 只送步驟 1 的網址代稱那格（只送一部分）
 *   { op: "deliver", from: "n0", to: "n1" },                         // 送 n0 現在的整份狀態
 *   { op: "dismiss", at: "n1", row: "a", cells: [{ dot: "n0#2", unit: "slug" }] },
 * ]);
 * out.devices.n1.a; // RowView：life、exists、currentGen、heads、shown、rescue、pending（model.ts 的 RowView）
 * out.dots[2];      // 步驟 2 用的 Dot："n0#3"（每台的序號從 1 起、每個本機步驟用一個；recover 用兩個）
 * ```
 *
 * - 台（`at`、`from`、`to`）與列（`row`）是任意字串（不能含 `#`、`|`）；第一次出現時是空的。每台各列分開存，列之間不合併。
 * - `Dot` 寫成 `"<台>#<序號>"`。每台的序號從 1 起，每一個本機步驟用掉一個（`recover` 用兩個：先給新列的 `create`，再給這一列的
 *   `DismissEvent`，`model.ts` 檔頭第 3 點）。
 * - `deliver`：把 `from` 現在每一列（或 `rows` 列出的幾列）的整份狀態合併進 `to`。`deliverStep`：只把第 `step` 個步驟當時寫下的元素
 *   送給 `to`（那一步的元素一起到；拆開各自送的窮舉在 `explore.ts` 的 `pieces`），用來做「不照因果順序送達」與重複送。
 *   加 `only` 時只送那一步裡列出的元素（`lives`：生命事件；`units`：這幾個欄位的格；`dismissals`：按掉），用來做「只送一部分」。
 * - `received`：每台每列收到過（含自己寫下）的元素，給 `model.ts` 的 `ackedOf` 算這台的 `acked`（號碼收齊才算）。
 * - `dismiss`／`recover` 的 `cells` 用 `{ dot, unit }` 指名，必須在那一台那一列的救回清單裡。
 * - 前提不成立（對已存在的列 `create`、對不存在的列 `write`／`purge`、按的格不在救回清單）丟 `PreconditionError`。
 * - `devices` 列出每一台碰過的每一列的檢視；`states` 是底層狀態（給性質測試用）。`variant` 只給負向對照用。
 */
import {
  type Cell,
  type Dot,
  dotKey,
  EMPTY,
  type LifeEvent,
  type DismissEvent,
  merge,
  type Node,
  PreconditionError,
  type RowView,
  SPEC,
  type State,
  rowStateOf,
  type Unit,
  type Val,
  type Variant,
  create,
  writeUnits,
  purge,
  refDismiss,
  refRecover,
  refRescue,
  view,
} from "./model.js";

export type RowId = string;
export interface CellRef {
  /** `"<台>#<序號>"`。 */
  readonly dot: string;
  readonly unit: Unit;
}

export type Step =
  | { readonly op: "create"; readonly at: Node; readonly row: RowId; readonly fields: ReadonlyArray<readonly [Unit, Val]> }
  | { readonly op: "write"; readonly at: Node; readonly row: RowId; readonly fields: ReadonlyArray<readonly [Unit, Val]> }
  | { readonly op: "purge"; readonly at: Node; readonly row: RowId }
  | { readonly op: "dismiss"; readonly at: Node; readonly row: RowId; readonly cells: readonly CellRef[] }
  | {
      readonly op: "recover";
      readonly at: Node;
      readonly row: RowId;
      readonly cells: readonly CellRef[];
      readonly newRow: RowId;
    }
  | { readonly op: "deliver"; readonly from: Node; readonly to: Node; readonly rows?: readonly RowId[] }
  | { readonly op: "deliverStep"; readonly step: number; readonly to: Node; readonly only?: DeliverOnly };

/** `deliverStep` 只送一部分時送哪些元素；沒列的不送。 */
export interface DeliverOnly {
  readonly lives?: boolean;
  readonly units?: readonly Unit[];
  readonly dismissals?: boolean;
}

/** 一個本機步驟寫下的元素（每列一份），`deliverStep` 送的就是這個。 */
export type Delta = ReadonlyMap<RowId, State>;

export interface ScenarioResult {
  /** 每一台、每一列的檢視。 */
  readonly devices: Readonly<Record<Node, Readonly<Record<RowId, RowView>>>>;
  /** 每一台、每一列的狀態（已正規化）。 */
  readonly states: ReadonlyMap<Node, ReadonlyMap<RowId, State>>;
  /** 第 i 步用的 `Dot`（`recover` 是 `DismissEvent` 的那一個；送達步驟是 `null`）。 */
  readonly dots: readonly (string | null)[];
  /** 第 i 步寫下的元素（送達步驟是 `null`）。 */
  readonly deltas: readonly (Delta | null)[];
  /** 每台、每列收到過（含自己寫下）的元素，一次送達一份；`deliver` 送的是來源當時的整份狀態。 */
  readonly received: ReadonlyMap<Node, ReadonlyMap<RowId, readonly State[]>>;
}

function pickOnly(S: State, only: DeliverOnly | undefined): State {
  if (!only) return S;
  return rowStateOf(
    only.lives ? S.lives.values() : [],
    [...S.cells.values()].filter((c) => only.units?.includes(c.unit) ?? false),
    only.dismissals ? S.dismissals.values() : [],
  );
}

/** 一台的狀態：每列一份，加上下一個序號。 */
export interface Device {
  readonly rows: ReadonlyMap<RowId, State>;
  readonly next: number;
}

/** 狀態裡比 `before` 多出來的元素（本機操作只加元素，`norm` 去掉的不算；同一步可能加在兩列）。 */
export function addedElements(before: State, after: State): State {
  const pick = <X>(a: ReadonlyMap<string, X>, b: ReadonlyMap<string, X>): X[] =>
    [...b].filter(([k]) => !a.has(k)).map(([, x]) => x);
  return rowStateOf(
    pick<LifeEvent>(before.lives, after.lives),
    pick<Cell>(before.cells, after.cells),
    pick<DismissEvent>(before.dismissals, after.dismissals),
  );
}

function findRescueCells(S: State, refs: readonly CellRef[], v: Variant): Cell[] {
  const r = refRescue(S, v);
  return refs.map((ref) => {
    const c = r.find((x) => dotKey(x.dot) === ref.dot && x.unit === ref.unit);
    if (!c) throw new PreconditionError(`${ref.dot} 的 ${ref.unit} 不在救回清單裡`);
    return c;
  });
}

/**
 * 一台做一個本機步驟，回傳新的這一台與這一步寫下的元素（`Delta`）。
 * 本機步驟寫下的元素＝為這一步新造的記錄；`norm` 可能同時去掉別的格子，但那不是「寫下」的。
 */
export function applyLocal(
  dev: Device,
  at: Node,
  step: Exclude<Step, { op: "deliver" } | { op: "deliverStep" }>,
  v: Variant = SPEC,
): { readonly device: Device; readonly delta: Delta; readonly dot: string } {
  const get = (r: RowId): State => dev.rows.get(r) ?? EMPTY;
  const dot: Dot = { origin: at, seq: dev.next };
  const rows = new Map(dev.rows);
  const delta = new Map<RowId, State>();
  const put = (r: RowId, before: State, after: State): void => {
    rows.set(r, after);
    delta.set(r, addedElements(before, after));
  };
  let used = 1;
  let reportDot = dot;
  const S = get(step.row);
  switch (step.op) {
    case "create":
      put(step.row, S, create(S, dot, step.fields, v));
      break;
    case "write":
      put(step.row, S, writeUnits(S, dot, step.fields, v));
      break;
    case "purge":
      put(step.row, S, purge(S, dot, v));
      break;
    case "dismiss":
      put(step.row, S, refDismiss(S, dot, findRescueCells(S, step.cells, v), v));
      break;
    case "recover": {
      if (step.newRow === step.row) throw new PreconditionError("recover：新列必須是另一個 id");
      const N = get(step.newRow);
      const dismissDot: Dot = { origin: at, seq: dev.next + 1 };
      const out = refRecover(S, dismissDot, findRescueCells(S, step.cells, v), N, dot, v);
      put(step.newRow, N, out.newRow);
      put(step.row, S, out.row);
      used = 2;
      reportDot = dismissDot;
      break;
    }
  }
  return { device: { rows, next: dev.next + used }, delta, dot: dotKey(reportDot) };
}

/** 把一份 `Delta`（或另一台的整份狀態）合併進一台。 */
export function deliverInto(dev: Device, incoming: ReadonlyMap<RowId, State>, v: Variant = SPEC): Device {
  const rows = new Map(dev.rows);
  for (const [r, S] of incoming) rows.set(r, merge(rows.get(r) ?? EMPTY, S, v));
  return { rows, next: dev.next };
}

/** 照順序執行每一步，回傳每台的檢視。 */
export function runScenario(steps: readonly Step[], variant: Variant = SPEC): ScenarioResult {
  const devices = new Map<Node, Device>();
  const dev = (n: Node): Device => devices.get(n) ?? { rows: new Map(), next: 1 };
  const dots: (string | null)[] = [];
  const deltas: (Delta | null)[] = [];
  const received = new Map<Node, Map<RowId, State[]>>();
  const got = (n: Node, rows: ReadonlyMap<RowId, State>): void => {
    const mine = received.get(n) ?? new Map<RowId, State[]>();
    received.set(n, mine);
    for (const [r, S] of rows) mine.set(r, [...(mine.get(r) ?? []), S]);
  };
  steps.forEach((step, i) => {
    if (step.op === "deliver") {
      const src = dev(step.from).rows;
      const picked = step.rows ? new Map([...src].filter(([r]) => step.rows!.includes(r))) : src;
      devices.set(step.to, deliverInto(dev(step.to), picked, variant));
      got(step.to, picked);
      dots.push(null);
      deltas.push(null);
    } else if (step.op === "deliverStep") {
      const d = deltas[step.step];
      if (!d || step.step >= i) throw new PreconditionError(`deliverStep：第 ${step.step} 步不是之前的本機步驟`);
      const picked = new Map([...d].map(([r, S]) => [r, pickOnly(S, step.only)] as const));
      devices.set(step.to, deliverInto(dev(step.to), picked, variant));
      got(step.to, picked);
      dots.push(null);
      deltas.push(null);
    } else {
      const out = applyLocal(dev(step.at), step.at, step, variant);
      devices.set(step.at, out.device);
      got(step.at, out.delta);
      dots.push(out.dot);
      deltas.push(out.delta);
    }
  });
  const views: Record<Node, Record<RowId, RowView>> = {};
  const states = new Map<Node, ReadonlyMap<RowId, State>>();
  for (const [n, d] of [...devices].sort(([a], [b]) => (a < b ? -1 : 1))) {
    views[n] = {};
    for (const [r, S] of [...d.rows].sort(([a], [b]) => (a < b ? -1 : 1))) views[n][r] = view(S, variant);
    states.set(n, d.rows);
  }
  return { devices: views, states, dots, deltas, received };
}
