/**
 * 永久刪除新設計的 TypeScript 參考模型：第 2.11 節（一列的狀態、合併、本機操作、檢視）與第 2.12 節（`drop`、`receive`、壓實）
 * 逐字翻譯。提案：docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md（issue #2305）。
 *
 * 只給測試用，不進產品。它是拿來和 `spine/stampedMerge/` 的實作做差分的另一份獨立寫法：這裡**不讀、不 import、不參考**
 * `stampedMerge/` 的任何程式，只照提案與 docs/decisions/sync-merge-is-join.md 寫，兩邊才不會犯同一個錯。重可讀輕效能：
 * 每個函式都照提案的定義直接算（例如檢視每次都重算 `norm`），沒有快取。
 *
 * 對外用的入口在 `world.ts`（一組操作 → 每台的檢視）；這個檔是模型本身，函式名字照提案。例外：四個名字和 repo 裡別的匯出撞名
 * （`npm run dup:names` 守門，不放寬），改成：`seen` → `seenOfGen`、`write` → `writeCell`、`receive` → `receiveWithFrontier`、
 * 顯示的值 → `shownValue`。每個函式上方仍寫提案的原式。
 *
 * ## 提案沒寫清楚、這裡怎麼做（每一項都在 PR 說明列出，沒有藏起來）
 *
 * 1. **一個 `Dot` 寫好幾格**：第 2.11 節的 `write u v` 只寫一個單位，但同一節的假設與第 6.6 節第二則要「改名同時寫標題與網址代稱、
 *    同一個 `Dot`」。這裡多一個 `writeUnits`：同一個 `Dot`、每個單位各一格，每一格的 `saw` 各自照 `write` 的式子對**操作前**的狀態算。
 *    `write u v` 就是只有一格的 `writeUnits`。
 * 2. **`create` 的格子 `saw := ∅`**：照表逐字。比建立先到的同一代寫入（`pending`）在建立之後和建立的格子並列成頭（衝突），
 *    建立不取代它們。提案沒說這是不是要的結果（第 6.4 節「建立不見」那一則寫明「待驗證」）。
 * 3. **`recover`**：表上寫「另一列（新的 id）`create` 並寫入 D 的值；這一列加一筆 `DismissEvent`」。這裡做成兩個 `Dot`：
 *    新列的 `create`（一個 `Dot`，D 的每一格當成建立的欄位）與這一列的 `DismissEvent`（另一個 `Dot`）。提案沒說兩邊共用一個號碼還是各一個；
 *    D 裡同一個單位有兩格（衝突的兩個頭）時，「寫入 D 的值」沒有定義，這裡拒絕（`PreconditionError`）。
 * 4. **顯示的值**：提案說「標記最大的頭（今天的 `compareOps`）」。模型的 `Dot` 沒有時鐘，這裡不讀 `compareOps`（在 `stampedMerge/`），
 *    改用固定的順序（`seq` 大的，同號比 `origin` 字串）。所以差分時比的是**頭的集合**與衝突，不是 `shown` 選了哪一個。
 * 5. **壓實後的代數放在哪裡**：第 2.11 節的狀態沒有「只剩代數」的位置，第 2.12 節說壓實「只留代數」。這裡給狀態加一欄 `keptLife`
 *    （沒壓實時是 0，所以第 2.11 節的每個式子不變），`life S` 取它與 `lives` 的最大值，`merge` 取兩邊的最大值，`drop` 不碰它。
 * 6. **壓實丟哪些**：照第 2.12 節第 2 點「可以丟的」：穩定的建立與刪除事件（整筆，代數記進 `keptLife`）、穩定的 `DismissEvent`。
 *    格子（`cells`）不丟：提案沒有把它們列在可以丟的裡面（它們是內容，已結束的早被 `norm` 去掉）。作者與時間不在模型裡。
 * 7. **性質 5 的第二句**：提案寫 `¬ superseded S c → c ∈ rescue S`，沒寫 `c` 要在哪裡。在 `S.cells`（已正規化）裡時這句幾乎是定義；
 *    測試用較強的版本：`c` 是這台**收到過**的任何一格（含之後被去掉的）。
 * 8. **`drop` 的「`S` 裡沒有的元素」**：生命事件與按掉照集合的元素相等（整筆記錄相同）；格子按**身分**認（`writeKey`：號碼、欄位、代、`saw`，不看值），
 *    `S` 裡有同一筆寫入的任何一份副本（含沒有值的）就算有。與實作認元素的方式（`unit.ts` 的 `cellKey`）和 Lean 的 `drop`（`HasCopy`）一致；
 *    不比含值的內容，不然只握有沒有值的副本的一台會把後到的有值那份丟掉。
 *
 * ## 三個反例與它們的修正（都只在送達不照因果順序或只送一部分時發生；提案已照修正改，第 2.8、2.11、2.12 節）
 *
 * 1. `purge` 的 `seen` 原本只記號碼：刪的人只收到一筆網址代稱寫入、沒收到它 `saw` 裡的改名（改名同一個 `Dot` 也寫了標題），
 *    `seen` 仍含改名的號碼，於是改名的**標題**那一格被結束，被它取代的更早的標題也一起去掉，沒進救回清單（性質 5 壞）。
 *    修正：`seen` 和 `dismiss` 的 `items` 一樣記「號碼＋欄位」，`ended` 照格問。舊寫法留作負向對照（變形 `seenBy: "dot"`）。
 * 2. 第 2.12 節原本的穩定條件（`DismissEvent` 自己的 `Dot` 與 `items` 都 `≤ F`）不夠：一台收到「按掉」卻還沒收到讓那一代死掉的
 *    刪除時，按掉在它那裡還沒生效；它照 `F` 壓實丟掉按掉，之後收到刪除，被按掉的格回到救回清單（性質 7b、7c 壞）。
 *    修正：`DismissEvent` 多記 `after`（按的時候讓那幾格的代死掉的生命事件的號碼），穩定還要 `after` 每一個 `≤ F`。
 *    舊寫法留作負向對照（變形 `stableDismissBy: "ownDot"`）。
 *
 * 3. 第 2.8 節的 `acked` 原本以號碼計（「每個來源連續握有到第幾號」）：只送一部分時，一台收到一個號碼的一格就回報握有它，
 *    之後收到同一個號碼的其他格被 `drop` 當成「`≤ F` 而這台沒有」丟掉（沒壓實也壞，性質 7a）。這份模型之前的 `stableFrontier`
 *    看的是「全世界一共送了這個號碼幾份」，裝置算不出來，所以窮舉沒抓到（PR #2384 的獨立審查找到）。
 *    修正：元素裡的 `Dot` 帶 `parts`（這個號碼一共寫了幾個元素），裝置收齊才算握有（`ackedOf`）；`F` 是每台 `acked` 的最小值。
 *    舊寫法留作負向對照（變形 `frontierBy: "anyPiece"`，第 12 條）。
 *
 * 反例與修正的固定測試在 permanentDeleteRef/scenarios.test.ts；窮舉在 exhaustive.test.ts、compaction.test.ts。
 */

// ---------------------------------------------------------------------------------------------------------------------
// 第 2.11 節「基本型別」

/** `Node`：節點編號。不能含 `#` 與 `|`（下面用它們組成集合的鍵）。 */
export type Node = string;
/**
 * `Dot = (origin : Node, seq : ℕ)`，`seq ≥ 1`：一筆寫入的身分。元素裡的 `Dot` 另外帶 `parts`：這個號碼一共寫了幾個元素
 * （第 2.11 節；`create` 是 1 ＋欄位數，`write` 是欄位數，`purge`、`dismiss` 是 1）。本機操作自己填，呼叫者給的 `parts` 會被蓋掉。
 * 它只給 `ackedOf`（「收齊才算」）用；身分、集合的鍵、`saw`／`seen`／`items`／`after` 都只看 `(origin, seq)`。
 */
export interface Dot {
  readonly origin: Node;
  readonly seq: number;
  readonly parts?: number;
}
/** `Gen`：`ℕ`，`≥ 1`，第幾代。 */
export type Gen = number;
/** `Unit`：這一列的欄位、JSON 鍵、掛在它上面的子列的每個欄位（例如 `child:card:a`）。不能含 `|`。 */
export type Unit = string;
/** `Val`：任意（模型不讀值）；`null` 當作「移除」（JSON 鍵的移除、子列被移除）。 */
export type Val = string | null;

/** `Finset Dot`，以 `dotKey` 表示每個元素。 */
export type DotSet = ReadonlySet<string>;
/** `Finset (Dot × Unit)`，以 `itemKey` 表示每個元素。 */
export type ItemSet = ReadonlySet<string>;

export function dotKey(d: Dot): string {
  return `${d.origin}#${d.seq}`;
}
export function parseDotKey(key: string): Dot {
  const at = key.lastIndexOf("#");
  return { origin: key.slice(0, at), seq: Number(key.slice(at + 1)) };
}
export function itemKey(d: Dot | string, u: Unit): string {
  return `${typeof d === "string" ? d : dotKey(d)}|${u}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// 第 2.11 節「狀態」

/**
 * `LifeEvent = { dot, life, seen }`：建立（`life` 奇數、`seen = ∅`）或永久刪除（`life` 偶數）。
 * `seen : Finset (Dot × Unit)`，以 `itemKey` 表示（變形 `seenBy: "dot"` 時是 `dotKey`，負向對照用）。
 */
export interface LifeEvent {
  readonly dot: Dot;
  readonly life: number;
  readonly seen: ItemSet;
}
/** `Cell = { dot, unit, gen, saw, val }`：一筆欄位寫入。 */
export interface Cell {
  readonly dot: Dot;
  readonly unit: Unit;
  readonly gen: Gen;
  readonly saw: DotSet;
  readonly val: Val;
}
/**
 * `DismissEvent = { dot, items, after }`：人在「救回」裡按一次「不要了」或「存成新筆記」。`after` 是按的時候讓那幾格的代死掉的
 * 生命事件（`life ≥ 2 · c.gen`）的號碼，只給第 2.12 節的穩定條件用，合併與檢視不讀它。
 */
export interface DismissEvent {
  readonly dot: Dot;
  readonly items: ItemSet;
  readonly after: DotSet;
}

/**
 * 一列的狀態：三個集合（`lives`、`cells`、`dismissals`），每個以元素的正規鍵為鍵（集合語意：同一筆記錄只有一份）。
 * `keptLife` 是第 2.12 節壓實留下的代數（檔頭第 5 點），沒壓實時是 0。
 */
export interface State {
  readonly lives: ReadonlyMap<string, LifeEvent>;
  readonly cells: ReadonlyMap<string, Cell>;
  readonly dismissals: ReadonlyMap<string, DismissEvent>;
  readonly keptLife: number;
}

const sorted = (s: ReadonlySet<string>): string[] => [...s].sort();
export const lifeEventKey = (e: LifeEvent): string => JSON.stringify(["L", dotKey(e.dot), e.life, sorted(e.seen)]);
export const cellKey = (c: Cell): string => JSON.stringify(["C", dotKey(c.dot), c.unit, c.gen, sorted(c.saw), c.val]);
export const dismissEventKey = (e: DismissEvent): string =>
  JSON.stringify(["D", dotKey(e.dot), sorted(e.items), sorted(e.after)]);

export const EMPTY: State = { lives: new Map(), cells: new Map(), dismissals: new Map(), keptLife: 0 };

/** 由元素組出狀態（不正規化）。 */
export function rowStateOf(
  lives: Iterable<LifeEvent>,
  cells: Iterable<Cell>,
  dismissals: Iterable<DismissEvent>,
  keptLife = 0,
): State {
  return {
    lives: new Map([...lives].map((e) => [lifeEventKey(e), e])),
    cells: new Map([...cells].map((c) => [cellKey(c), c])),
    dismissals: new Map([...dismissals].map((e) => [dismissEventKey(e), e])),
    keptLife,
  };
}

/** 兩份狀態相同：三個集合的元素相同、`keptLife` 相同。 */
export function stateEquals(a: State, b: State): boolean {
  return stateKey(a) === stateKey(b);
}
/** 狀態的正規鍵（相同的狀態得到相同的字串）。 */
export function stateKey(s: State): string {
  return JSON.stringify([[...s.lives.keys()].sort(), [...s.cells.keys()].sort(), [...s.dismissals.keys()].sort(), s.keptLife]);
}

// ---------------------------------------------------------------------------------------------------------------------
// 負向對照用的變形（第 6.2 節第 8、9、10、11 條、第 2.11 節性質 1 說明裡的初稿 `dismiss`）。預設 `SPEC` 就是提案的寫法。

export interface Variant {
  /** `dismiss`／`recover` 的 `items`：`withSaw`＝提案（連同它們看過的同一欄位的格）；`clickedOnly`＝初稿（只記按的那幾格）。 */
  readonly dismissItems: "withSaw" | "clickedOnly";
  /** `ended` 問 `dismissed` 的方式：`dotAndUnit`＝提案（號碼＋欄位）；`dotOnly`＝負向對照第 9 條（只記號碼）。 */
  readonly dismissedBy: "dotAndUnit" | "dotOnly";
  /**
   * 壓實判斷 `DismissEvent` 穩定：`ownDotAndAfter`＝提案（自己的 `Dot`、`items`、`after` 都 `≤ F`）；
   * `ownDot`＝負向對照第 11 條（舊的提案：不看 `after`）；`itemDots`＝負向對照第 8 條（只看被按掉那筆的號碼）。
   */
  readonly stableDismissBy: "ownDotAndAfter" | "ownDot" | "itemDots";
  /** `purge` 的 `seen` 與 `ended` 怎麼問：`dotAndUnit`＝提案（號碼＋欄位）；`dot`＝負向對照第 10 條（舊的提案：只記號碼）。 */
  readonly seenBy: "dotAndUnit" | "dot";
  /**
   * `ackedOf` 什麼時候把一個號碼算進 `acked`：`complete`＝提案（那個號碼的 `parts` 個元素都收到過）；
   * `anyPiece`＝負向對照第 12 條（收到任一份就算）。
   */
  readonly frontierBy: "complete" | "anyPiece";
}
export const SPEC: Variant = {
  dismissItems: "withSaw",
  dismissedBy: "dotAndUnit",
  stableDismissBy: "ownDotAndAfter",
  seenBy: "dotAndUnit",
  frontierBy: "complete",
};

/** 本機操作寫下的元素帶的 `Dot`：填上這個號碼一共寫了幾個元素。 */
function withParts(dot: Dot, parts: number): Dot {
  return { origin: dot.origin, seq: dot.seq, parts };
}

/** 集合鍵裡的號碼部分（`itemKey` 去掉欄位；本來就是 `dotKey` 時不變）。 */
export function dotPart(key: string): string {
  const bar = key.lastIndexOf("|");
  return bar < 0 ? key : key.slice(0, bar);
}

// ---------------------------------------------------------------------------------------------------------------------
// 第 2.11 節「由狀態算出的量」

/** `life S = max ({0} ∪ { e.life | e ∈ S.lives })`（加上壓實留下的 `keptLife`，檔頭第 5 點）。 */
export function life(S: State): number {
  let l = Math.max(0, S.keptLife);
  for (const e of S.lives.values()) l = Math.max(l, e.life);
  return l;
}
/** `gen l = (l + 1) / 2`（整數除法）。 */
export function gen(l: number): Gen {
  return Math.floor((l + 1) / 2);
}
/** `alive l = l 是奇數`。 */
export function alive(l: number): boolean {
  return l % 2 === 1;
}
/** `seen S g = ⋃ { e.seen | e ∈ S.lives, e.life = 2g }`：第 g 代每一次永久刪除看過的格（號碼＋欄位）的聯集。 */
export function seenOfGen(S: State, g: Gen): ItemSet {
  const out = new Set<string>();
  for (const e of S.lives.values()) if (e.life === 2 * g) for (const d of e.seen) out.add(d);
  return out;
}
/** `(c.dot, c.unit) ∈ seen S c.gen`（變形 `seenBy: "dot"` 時只問 `c.dot`）。 */
export function seenCovers(S: State, c: Cell, v: Variant = SPEC): boolean {
  return seenOfGen(S, c.gen).has(v.seenBy === "dot" ? dotKey(c.dot) : itemKey(c.dot, c.unit));
}
/** `dead S g = (life S ≥ 2g)`。 */
export function dead(S: State, g: Gen): boolean {
  return life(S) >= 2 * g;
}
/** `superseded S c = ∃ c' ∈ S.cells, c'.unit = c.unit ∧ c'.gen = c.gen ∧ c.dot ∈ c'.saw`。 */
export function superseded(S: State, c: Cell): boolean {
  const k = dotKey(c.dot);
  for (const x of S.cells.values()) if (x.unit === c.unit && x.gen === c.gen && x.saw.has(k)) return true;
  return false;
}
/** `dismissed S = ⋃ { e.items | e ∈ S.dismissals }`（`Finset (Dot × Unit)`）。 */
export function dismissed(S: State): ItemSet {
  const out = new Set<string>();
  for (const e of S.dismissals.values()) for (const i of e.items) out.add(i);
  return out;
}
/** `ended S c = dead S c.gen ∧ ((c.dot, c.unit) ∈ seen S c.gen ∨ (c.dot, c.unit) ∈ dismissed S)`。 */
export function ended(S: State, c: Cell, v: Variant = SPEC): boolean {
  if (!dead(S, c.gen)) return false;
  if (seenCovers(S, c, v)) return true;
  const ds = dismissed(S);
  if (v.dismissedBy === "dotOnly") {
    // 負向對照第 9 條：只問號碼，不分欄位。
    const k = dotKey(c.dot);
    for (const i of ds) if (dotPart(i) === k) return true;
    return false;
  }
  return ds.has(itemKey(c.dot, c.unit));
}
/**
 * 沒有值的副本（實作 `unit.ts` 的 `valueless`：一台留著標記、沒留值）。提案第 2.11 節沒有這一項；Lean 的 `Cell.valueless` 與
 * `shadowed` 有：同一筆寫入（號碼、欄位、代、`saw` 相同）有值的那份在時，去掉沒有值的那份（實作 `maximalHeads` 留有值的）。
 * 只有隨機對拍（leanDifferential.ts 的 `deliverKept`）做得出這種格；窮舉與性質測試不會碰到。
 */
export const VALUELESS = "\u0000valueless";
const writeKey = (c: Cell): string => JSON.stringify([dotKey(c.dot), c.unit, c.gen, sorted(c.saw)]);

/** `norm S = { S with cells := { c ∈ S.cells | ¬ superseded S c ∧ ¬ ended S c } }`。`lives` 與 `dismissals` 不正規化。 */
export function norm(S: State, v: Variant = SPEC): State {
  const valued = new Set([...S.cells.values()].filter((c) => c.val !== VALUELESS).map(writeKey));
  const cells = new Map<string, Cell>();
  for (const [k, c] of S.cells) {
    if (c.val === VALUELESS && valued.has(writeKey(c))) continue;
    if (!superseded(S, c) && !ended(S, c, v)) cells.set(k, c);
  }
  return { ...S, cells };
}

// ---------------------------------------------------------------------------------------------------------------------
// 第 2.11 節「合併」與「順序」

function union<T>(a: ReadonlyMap<string, T>, b: ReadonlyMap<string, T>): Map<string, T> {
  const out = new Map(a);
  for (const [k, x] of b) out.set(k, x);
  return out;
}

/** `merge S T = norm (S.lives ∪ T.lives, S.cells ∪ T.cells, S.dismissals ∪ T.dismissals)`；`keptLife` 取最大（檔頭第 5 點）。 */
export function merge(S: State, T: State, v: Variant = SPEC): State {
  return norm(
    {
      lives: union(S.lives, T.lives),
      cells: union(S.cells, T.cells),
      dismissals: union(S.dismissals, T.dismissals),
      keptLife: Math.max(S.keptLife, T.keptLife),
    },
    v,
  );
}

/** `S ≤ T` 定義為 `merge S T = T`。 */
export function leq(S: State, T: State, v: Variant = SPEC): boolean {
  return stateEquals(merge(S, T, v), T);
}

// ---------------------------------------------------------------------------------------------------------------------
// 第 2.11 節「本機操作」（節點 n、下一個序號 k，新的 `Dot` 是 (n, k)；l = life S、g = gen l）。每個操作加入元素之後 `norm`。

/** 本機操作的前提不成立（例如對已存在的列 `create`）。 */
export class PreconditionError extends Error {}

function add(S: State, extra: { lives?: LifeEvent[]; cells?: Cell[]; dismissals?: DismissEvent[] }, v: Variant): State {
  return norm(
    {
      lives: union(S.lives, rowStateOf(extra.lives ?? [], [], []).lives),
      cells: union(S.cells, rowStateOf([], extra.cells ?? [], []).cells),
      dismissals: union(S.dismissals, rowStateOf([], [], extra.dismissals ?? []).dismissals),
      keptLife: S.keptLife,
    },
    v,
  );
}

function assertDistinctUnits(fields: ReadonlyArray<readonly [Unit, Val]>, op: string): void {
  if (new Set(fields.map(([u]) => u)).size !== fields.length) throw new PreconditionError(`${op}：欄位重複`);
}

/**
 * 表「本機操作」`create`：前提 `¬ alive l`；`lives += { dot, life := l + 1, seen := ∅ }`；建立時給的欄位各一個 `Cell`，
 * `gen := gen (l + 1)`，`saw := ∅`（檔頭第 2 點）。
 */
export function create(S: State, dot: Dot, fields: ReadonlyArray<readonly [Unit, Val]>, v: Variant = SPEC): State {
  const l = life(S);
  if (alive(l)) throw new PreconditionError("create：這一列已經存在");
  assertDistinctUnits(fields, "create");
  const g = gen(l + 1);
  const d = withParts(dot, 1 + fields.length);
  return add(
    S,
    {
      lives: [{ dot: d, life: l + 1, seen: new Set() }],
      cells: fields.map(([unit, val]) => ({ dot: d, unit, gen: g, saw: new Set<string>(), val })),
    },
    v,
  );
}

/** `write u v` 的 `saw`：`⋃ { {h.dot} ∪ h.saw | h ∈ S.cells, h.unit = u, h.gen = g }`。 */
function sawFor(S: State, u: Unit, g: Gen): DotSet {
  const out = new Set<string>();
  for (const h of S.cells.values()) {
    if (h.unit !== u || h.gen !== g) continue;
    out.add(dotKey(h.dot));
    for (const d of h.saw) out.add(d);
  }
  return out;
}

/**
 * 表「本機操作」`write u v`，推廣成同一個 `Dot` 寫好幾格（檔頭第 1 點）：前提 `alive l`；每一格
 * `cells += { dot, unit := u, gen := g, saw := ⋃ { {h.dot} ∪ h.saw | h ∈ S.cells, h.unit = u, h.gen = g }, val := v }`，
 * `saw` 對操作前的 `S` 算。
 */
export function writeUnits(S: State, dot: Dot, fields: ReadonlyArray<readonly [Unit, Val]>, v: Variant = SPEC): State {
  const l = life(S);
  if (!alive(l)) throw new PreconditionError("write：這一列不存在");
  if (fields.length === 0) throw new PreconditionError("write：沒有欄位");
  assertDistinctUnits(fields, "write");
  const g = gen(l);
  const d = withParts(dot, fields.length);
  return add(S, { cells: fields.map(([unit, val]) => ({ dot: d, unit, gen: g, saw: sawFor(S, unit, g), val })) }, v);
}

/** 表「本機操作」`write u v`（一格）。 */
export function writeCell(S: State, dot: Dot, u: Unit, val: Val, v: Variant = SPEC): State {
  return writeUnits(S, dot, [[u, val]], v);
}

/**
 * 表「本機操作」`purge`：前提 `alive l`；
 * `lives += { dot, life := l + 1, seen := ⋃ { {(c.dot, c.unit)} ∪ { (d, c.unit) | d ∈ c.saw } | c ∈ S.cells, c.gen = g } }`。
 * 變形 `seenBy: "dot"`（舊的提案）：`seen := ⋃ { {c.dot} ∪ c.saw | … }`。
 */
export function purge(S: State, dot: Dot, v: Variant = SPEC): State {
  const l = life(S);
  if (!alive(l)) throw new PreconditionError("purge：這一列不存在");
  const g = gen(l);
  const s = new Set<string>();
  for (const c of S.cells.values()) {
    if (c.gen !== g) continue;
    if (v.seenBy === "dot") {
      s.add(dotKey(c.dot));
      for (const d of c.saw) s.add(d);
      continue;
    }
    s.add(itemKey(c.dot, c.unit));
    for (const d of c.saw) s.add(itemKey(d, c.unit));
  }
  return add(S, { lives: [{ dot: withParts(dot, 1), life: l + 1, seen: s }] }, v);
}

/** `items := ⋃ { {(c.dot, c.unit)} ∪ { (d, c.unit) | d ∈ c.saw } | c ∈ D }`（初稿：只有 `(c.dot, c.unit)`）。 */
function dismissItemsOf(D: readonly Cell[], v: Variant): ItemSet {
  const out = new Set<string>();
  for (const c of D) {
    out.add(itemKey(c.dot, c.unit));
    if (v.dismissItems === "withSaw") for (const d of c.saw) out.add(itemKey(d, c.unit));
  }
  return out;
}

function assertInRescue(S: State, D: readonly Cell[], op: string, v: Variant): void {
  const r = new Set([...refRescue(S, v)].map(cellKey));
  for (const c of D) if (!r.has(cellKey(c))) throw new PreconditionError(`${op}：${dotKey(c.dot)} 的 ${c.unit} 不在救回清單裡`);
}

/** `after := { e.dot | e ∈ S.lives, c ∈ D, e.life ≥ 2 · c.gen }`：按的時候讓那幾格的代死掉的生命事件。 */
function dismissAfterOf(S: State, D: readonly Cell[]): DotSet {
  const out = new Set<string>();
  for (const e of S.lives.values()) if (D.some((c) => e.life >= 2 * c.gen)) out.add(dotKey(e.dot));
  return out;
}

/** 表「本機操作」`dismiss D`：前提 `D ⊆ rescue S`；`dismissals += { dot, items := …, after := … }`。 */
export function refDismiss(S: State, dot: Dot, D: readonly Cell[], v: Variant = SPEC): State {
  assertInRescue(S, D, "dismiss", v);
  return add(S, { dismissals: [{ dot: withParts(dot, 1), items: dismissItemsOf(D, v), after: dismissAfterOf(S, D) }] }, v);
}

/**
 * 表「本機操作」`recover D`：前提 `D ⊆ rescue S`；另一列（新的 id）`create` 並寫入 D 的值；這一列加一筆 `DismissEvent`，
 * `items` 同 `dismiss`。兩個 `Dot`（檔頭第 3 點）：`createDot` 給新列，`dismissDot` 給這一列。
 */
export function refRecover(
  S: State,
  dismissDot: Dot,
  D: readonly Cell[],
  newRow: State,
  createDot: Dot,
  v: Variant = SPEC,
): { readonly row: State; readonly newRow: State } {
  assertInRescue(S, D, "recover", v);
  const fields = D.map((c) => [c.unit, c.val] as const);
  assertDistinctUnits(fields, "recover");
  return { row: refDismiss(S, dismissDot, D, v), newRow: create(newRow, createDot, fields, v) };
}

// ---------------------------------------------------------------------------------------------------------------------
// 第 2.11 節「檢視」

/** `exists S = alive (life S)`。 */
export function exists(S: State): boolean {
  return alive(life(S));
}
/** `currentGen S = gen (life S)`。 */
export function currentGen(S: State): Gen {
  return gen(life(S));
}
/** 第 2.7 節守門 1 的 `rowLife`：這一列現在是第幾代、活著嗎。 */
export function refRowLife(S: State): { readonly life: number; readonly gen: Gen; readonly alive: boolean } {
  const l = life(S);
  return { life: l, gen: gen(l), alive: alive(l) };
}
/** `heads S u = { c ∈ (norm S).cells | c.unit = u ∧ c.gen = currentGen S ∧ alive (life S) }`。 */
export function refHeads(S: State, u: Unit, v: Variant = SPEC): Cell[] {
  if (!exists(S)) return [];
  const g = currentGen(S);
  return [...norm(S, v).cells.values()].filter((c) => c.unit === u && c.gen === g);
}
/** 固定順序：`seq` 大的在前，同號比 `origin`（檔頭第 4 點，代替 `compareOps`）。 */
function byDotDesc(a: Cell, b: Cell): number {
  return b.dot.seq - a.dot.seq || (a.dot.origin < b.dot.origin ? 1 : a.dot.origin > b.dot.origin ? -1 : 0);
}
/** 顯示的值＝「標記最大的頭」（檔頭第 4 點）；沒有頭時 `undefined`。 */
export function shownValue(S: State, u: Unit, v: Variant = SPEC): Val | undefined {
  return refHeads(S, u, v).sort(byDotDesc)[0]?.val;
}
/** 衝突＝顯示的頭以外、內容不同的頭。 */
export function conflicts(S: State, u: Unit, v: Variant = SPEC): Cell[] {
  const [first, ...rest] = refHeads(S, u, v).sort(byDotDesc);
  return first ? rest.filter((c) => c.val !== first.val) : [];
}
/** `rescue S = { c ∈ (norm S).cells | dead S c.gen }`。 */
export function refRescue(S: State, v: Variant = SPEC): Cell[] {
  return [...norm(S, v).cells.values()].filter((c) => dead(S, c.gen));
}
/** `pending S = { c ∈ (norm S).cells | c.gen > currentGen S }`。 */
export function refPending(S: State, v: Variant = SPEC): Cell[] {
  const g = currentGen(S);
  return [...norm(S, v).cells.values()].filter((c) => c.gen > g);
}
/** 這一列 `norm S` 裡出現過的單位（給檢視列舉用）。 */
export function unitsOf(S: State, v: Variant = SPEC): Unit[] {
  return [...new Set([...norm(S, v).cells.values()].map((c) => c.unit))].sort();
}

// ---------------------------------------------------------------------------------------------------------------------
// 第 2.12 節第 2 點：穩定的邊界 `F`、`drop`、`receive`、壓實

/** `F`：每個來源一個號碼（沒列的來源是 0）。 */
export type Frontier = ReadonlyMap<Node, number>;

/** `Dot ≤ F`。 */
export function dotLeq(d: Dot | string, F: Frontier): boolean {
  const x = typeof d === "string" ? parseDotKey(d) : d;
  return x.seq <= (F.get(x.origin) ?? 0);
}
/** 兩台的 `F` 合併時逐來源取最大。 */
export function joinFrontier(a: Frontier, b: Frontier): Frontier {
  const out = new Map(a);
  for (const [o, n] of b) out.set(o, Math.max(out.get(o) ?? 0, n));
  return out;
}

/**
 * 第 2.8 節的 `acked`：一台**自己**從它收到過的元素算出「每個來源連續握有到第幾號」。`received` 是這台收到過（含自己寫下）的元素，
 * 收到之後被 `norm` 去掉的也算（傳進來的是收到的東西，不是現在的狀態）。
 * 「握有一個號碼」＝**收齊**：那個號碼的 `parts` 個元素都收到過（以元素的身分去重：生命事件、按掉、每個欄位的格）。
 * 只送一部分時，收到一個號碼的一格不表示握有它的其他格；照「收到任一份就算」（變形 `anyPiece`，負向對照第 12 條）會把還沒到的格
 * 當成「`≤ F` 而這台沒有」，被 `drop` 丟掉（第 6.6 節第六則）。這裡只用這台收到過的東西，不看別台或「全世界一共送了幾份」。
 * 一個 `Dot` 在模型裡只寫一列（`recover` 用兩個號碼），所以逐列算就是逐號碼算；實作的一個號碼可能跨列，元素數也跨列計。
 */
export function ackedOf(received: Iterable<State>, v: Variant = SPEC): Frontier {
  const parts = new Map<string, number>();
  const got = new Map<string, Set<string>>();
  const note = (d: Dot, element: string): void => {
    const k = dotKey(d);
    if (d.parts !== undefined) parts.set(k, d.parts);
    let s = got.get(k);
    if (!s) got.set(k, (s = new Set()));
    s.add(element);
  };
  for (const S of received) {
    for (const e of S.lives.values()) note(e.dot, "life");
    for (const c of S.cells.values()) note(c.dot, `cell|${c.unit}`);
    for (const e of S.dismissals.values()) note(e.dot, "dismissal");
  }
  const holds = (k: string): boolean => {
    const s = got.get(k);
    if (!s) return false;
    if (v.frontierBy === "anyPiece") return true;
    const n = parts.get(k);
    return n !== undefined && s.size >= n;
  };
  const F = new Map<Node, number>();
  for (const origin of new Set([...got.keys()].map((k) => parseDotKey(k).origin))) {
    let k = 0;
    while (holds(dotKey({ origin, seq: k + 1 }))) k++;
    if (k > 0) F.set(origin, k);
  }
  return F;
}

/** 每個來源取最小（沒列的來源是 0）：中心照每一台的 `acked` 算 `F`（第 2.12 節第 2 點）。 */
export function meetFrontiers(all: readonly Frontier[]): Frontier {
  const out = new Map<Node, number>();
  if (all.length === 0) return out;
  for (const o of new Set(all.flatMap((f) => [...f.keys()]))) {
    const m = Math.min(...all.map((f) => f.get(o) ?? 0));
    if (m > 0) out.set(o, m);
  }
  return out;
}

/** `drop F S T`：從 `T` 拿掉每一個 `Dot ≤ F`、而 `S` 裡沒有的元素（`LifeEvent`、`Cell`、`DismissEvent`）。 */
export function drop(F: Frontier, S: State, T: State): State {
  const keep = <X extends { dot: Dot }>(mine: ReadonlyMap<string, X>, theirs: ReadonlyMap<string, X>): Map<string, X> =>
    new Map([...theirs].filter(([k, x]) => !(dotLeq(x.dot, F) && !mine.has(k))));
  // 格子：這一台有沒有它，按身分（同一筆寫入的任何一份副本），不看值。
  const mineWrites = new Set([...S.cells.values()].map(writeKey));
  return {
    lives: keep(S.lives, T.lives),
    cells: new Map([...T.cells].filter(([, c]) => !(dotLeq(c.dot, F) && !mineWrites.has(writeKey(c))))),
    dismissals: keep(S.dismissals, T.dismissals),
    keptLife: T.keptLife,
  };
}

/** `receive F S T = merge S (drop F S T)`。 */
export function receiveWithFrontier(F: Frontier, S: State, T: State, v: Variant = SPEC): State {
  return merge(S, drop(F, S, T), v);
}

/**
 * 「一個事件穩定了」：它自己的 `Dot ≤ F`，而且它的 `seen`、`saw`、`items` 裡每一個 `Dot ≤ F`；`DismissEvent` 另外要 `after` 每一個
 * `≤ F`（每一台都已經握有讓那一代死掉的刪除，所以這次按掉在每一台都已生效）。
 * 負向對照：第 11 條（`ownDot`，舊的提案）不看 `after`；第 8 條（`itemDots`）只看被按掉那筆的號碼。
 */
export function stableLife(F: Frontier, e: LifeEvent): boolean {
  return dotLeq(e.dot, F) && [...e.seen].every((d) => dotLeq(dotPart(d), F));
}
export function stableDismiss(F: Frontier, e: DismissEvent, v: Variant = SPEC): boolean {
  const itemsLeq = [...e.items].every((i) => dotLeq(dotPart(i), F));
  if (v.stableDismissBy === "itemDots") return itemsLeq;
  const own = dotLeq(e.dot, F) && itemsLeq;
  if (v.stableDismissBy === "ownDot") return own;
  return own && [...e.after].every((d) => dotLeq(d, F));
}

/**
 * `compact F S`：丟掉穩定的建立與刪除事件（代數記進 `keptLife`，「永遠不丟的：每一個 id 的代數」）與穩定的 `DismissEvent`。
 * 格子不動（檔頭第 6 點）。前提：`F` 對已知的裝置集合穩定（呼叫者負責）。
 */
export function compact(F: Frontier, S: State, v: Variant = SPEC): State {
  let keptLife = S.keptLife;
  const lives = new Map<string, LifeEvent>();
  for (const [k, e] of S.lives) {
    if (stableLife(F, e)) keptLife = Math.max(keptLife, e.life);
    else lives.set(k, e);
  }
  const dismissals = new Map([...S.dismissals].filter(([, e]) => !stableDismiss(F, e, v)));
  return norm({ lives, cells: S.cells, dismissals, keptLife }, v);
}

// ---------------------------------------------------------------------------------------------------------------------
// 第 2.12 節性質 7 的 `view`：`exists`、`currentGen`、`heads`、`rescue`、`pending`。

export interface CellView {
  readonly dot: string;
  readonly unit: Unit;
  readonly gen: Gen;
  readonly val: Val;
}
export interface RowView {
  readonly life: number;
  readonly exists: boolean;
  readonly currentGen: Gen;
  /** 每個有頭的單位：頭（依 `dot` 排序）。 */
  readonly heads: Readonly<Record<Unit, readonly CellView[]>>;
  /** 每個有頭的單位：顯示的值（檔頭第 4 點：差分時不比這一欄）。 */
  readonly shown: Readonly<Record<Unit, Val>>;
  readonly rescue: readonly CellView[];
  readonly pending: readonly CellView[];
}

function cellView(c: Cell): CellView {
  return { dot: dotKey(c.dot), unit: c.unit, gen: c.gen, val: c.val };
}
function tidy(cs: readonly Cell[]): CellView[] {
  return cs.map(cellView).sort((a, b) => (a.unit + "|" + a.dot < b.unit + "|" + b.dot ? -1 : 1));
}

/** 一列的檢視（畫面讀的；合併時不寫回）。 */
export function view(S: State, v: Variant = SPEC): RowView {
  const hs: Record<Unit, CellView[]> = {};
  const sh: Record<Unit, Val> = {};
  for (const u of unitsOf(S, v)) {
    const h = refHeads(S, u, v);
    if (h.length === 0) continue;
    hs[u] = tidy(h);
    sh[u] = shownValue(S, u, v) as Val;
  }
  return {
    life: life(S),
    exists: exists(S),
    currentGen: currentGen(S),
    heads: hs,
    shown: sh,
    rescue: tidy(refRescue(S, v)),
    pending: tidy(refPending(S, v)),
  };
}
/** 檢視的正規鍵（相同的檢視得到相同的字串）。 */
export function rowViewKey(r: RowView): string {
  return JSON.stringify(r);
}
