/-
永久刪除新設計的模型：照提案第 2.11 節（`docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md`）
逐條寫成 Lean。一列（一個 id）的狀態。

寫法上的取捨（README「模型怎麼寫」有白話）：
* 集合用 `List` 表示，「相等」是 `Same`（三個部分的元素相同），不是 `=`：串列的順序與重複不算數。
  這樣不需要 Mathlib 的 `Finset`，整個專案只靠 Lean 本身。
* 判斷（`superseded`、`ended`…）寫成命題，用 `decide` 變成可執行的布林值，執行檔與證明用同一份定義。
-/
namespace Onden

/-- 節點（裝置）。 -/
abbrev Node := String
/-- 欄位（提案的 `Unit`；Lean 已經有一個叫 `Unit` 的型別，所以改名）。 -/
abbrev UnitName := String
/-- 值。模型不讀值，只為了執行檔能把頭的內容印出來。 -/
abbrev Val := String

/-- 一筆寫入的身分：哪一台、第幾號。 -/
structure Dot where
  origin : Node
  seq : Nat
deriving DecidableEq, Repr, Inhabited

/-- 建立（`life` 奇數，`seen = []`）或永久刪除（`life` 偶數，`seen` ＝刪的人握有的那一代的格，**號碼＋欄位**）。
`life2`：**第二則筆記**的生命事件（掛在兩則筆記上的列，例如連結、筆記的父層，實作的 `gen_other`）用這一欄，`life` 是 0；
這一列自己的生命事件 `life2` 是 0。所以 `life`（這一列的代數）只由這一列自己的事件決定，`life2` 只由第二則筆記的。
`parts`：同一個號碼一共寫了幾個元素（提案第 2.11 節；只給「收齊才算」用，`merge`、`norm`、檢視都不讀）。 -/
structure LifeEvent where
  dot : Dot
  life : Nat
  life2 : Nat
  seen : List (Dot × UnitName)
  parts : Nat
deriving DecidableEq, Repr

/-- 一筆欄位寫入：寫在第幾代、寫的時候看過同一欄位同一代的哪些寫入（實作 `unit.ts` 的 `Cell`）。
* `genOther`：這一格掛在**第二則筆記**上時（連結、筆記的父層），寫的時候第二則筆記是第幾代；不掛在第二則筆記上是 0
  （實作的 `genOther` 不存在）。「同一代」是 `(gen, genOther)` 這一對（`unit.ts` `sameGeneration`）。
* `deleted`：清空（欄位的墓碑、JSON 鍵的移除）。**一筆普通的寫入**：`norm`、`merge`、`superseded`、`ended` 都不讀它，只有檢視印值時讀。
* `valueless`：這一份**副本**不知道寫了什麼值（`unit.ts` `valueless`：一台留著標記、沒留值）。副本的記號，不是值：
  同一筆寫入一份有值、一份沒有時，`norm` 留有值的那份（`shadowed`；`maximalHeads`「the one with the value is kept」）。 -/
structure Cell where
  dot : Dot
  unit : UnitName
  gen : Nat
  genOther : Nat
  saw : List Dot
  val : Val
  deleted : Bool
  valueless : Bool
  parts : Nat
deriving DecidableEq, Repr

/-- 在「救回」裡按一次「不要了」或「存成新筆記」。有自己的 `Dot`；`items` 是按掉的格（號碼＋欄位）。 -/
structure DismissEvent where
  dot : Dot
  items : List (Dot × UnitName)
  parts : Nat
deriving DecidableEq, Repr

/-- 一列的狀態：三個集合。 -/
structure State where
  lives : List LifeEvent
  cells : List Cell
  dismissals : List DismissEvent
deriving DecidableEq, Repr

def State.empty : State := ⟨[], [], []⟩

/-! ## 由狀態算出的量 -/

def maxLife : List LifeEvent → Nat
  | [] => 0
  | e :: es => max e.life (maxLife es)

/-- `life S = max ({0} ∪ { e.life | e ∈ S.lives })` -/
def life (S : State) : Nat := maxLife S.lives

def maxLife2 : List LifeEvent → Nat
  | [] => 0
  | e :: es => max e.life2 (maxLife2 es)

/-- 第二則筆記的代數（掛在兩則筆記上的列用）。 -/
def life2 (S : State) : Nat := maxLife2 S.lives

/-- `gen l = (l + 1) / 2` -/
def genOf (l : Nat) : Nat := (l + 1) / 2

/-- `alive l = l 是奇數` -/
def alive (l : Nat) : Prop := l % 2 = 1
instance (l : Nat) : Decidable (alive l) := inferInstanceAs (Decidable (l % 2 = 1))

/-- `p ∈ seen S g`：第 g 代某一次永久刪除看過 `p` 這一格（號碼＋欄位）。 -/
def inSeen (S : State) (g : Nat) (p : Dot × UnitName) : Prop := ∃ e ∈ S.lives, e.life = 2 * g ∧ p ∈ e.seen
instance (S : State) (g : Nat) (p : Dot × UnitName) : Decidable (inSeen S g p) := by
  unfold inSeen; infer_instance

/-- `dead S g = (life S ≥ 2g)` -/
def dead (S : State) (g : Nat) : Prop := 2 * g ≤ life S
instance (S : State) (g : Nat) : Decidable (dead S g) := by unfold dead; infer_instance

/-- 第二則筆記的第 g 代某一次永久刪除看過 `p` 這一格。 -/
def inSeen2 (S : State) (g : Nat) (p : Dot × UnitName) : Prop :=
  ∃ e ∈ S.lives, e.life2 = 2 * g ∧ p ∈ e.seen
instance (S : State) (g : Nat) (p : Dot × UnitName) : Decidable (inSeen2 S g p) := by
  unfold inSeen2; infer_instance

/-- 一格掛在第二則筆記上（`genOther ≥ 1`），而那一代第二則筆記已經死了。 -/
def dead2 (S : State) (g : Nat) : Prop := 1 ≤ g ∧ 2 * g ≤ life2 S
instance (S : State) (g : Nat) : Decidable (dead2 S g) := by unfold dead2; infer_instance

/-- 同一欄位、同一代（`gen` 與 `genOther` 都相同）裡，有一筆寫入看過 `c`。 -/
def superseded (S : State) (c : Cell) : Prop :=
  ∃ c' ∈ S.cells, c'.unit = c.unit ∧ c'.gen = c.gen ∧ c'.genOther = c.genOther ∧ c.dot ∈ c'.saw
instance (S : State) (c : Cell) : Decidable (superseded S c) := by unfold superseded; infer_instance

/-- 一筆寫入去掉值的樣子（同一筆寫入的每一份副本都一樣，`unit.ts` `sameWrite` 的 `bare`）。 -/
def Cell.bare (c : Cell) : Cell := { c with val := "", valueless := true }

/-- 這一份是沒有值的副本，而同一筆寫入有值的副本也在：留有值的那份。 -/
def shadowed (S : State) (c : Cell) : Prop :=
  c.valueless = true ∧ ∃ c' ∈ S.cells, c'.valueless = false ∧ c'.bare = c.bare
instance (S : State) (c : Cell) : Decidable (shadowed S c) := by unfold shadowed; infer_instance

/-- `p ∈ dismissed S` -/
def dismissed (S : State) (p : Dot × UnitName) : Prop := ∃ e ∈ S.dismissals, p ∈ e.items
instance (S : State) (p : Dot × UnitName) : Decidable (dismissed S p) := by unfold dismissed; infer_instance

/-- 被它那一代的刪除結束，或人已處理過這一格。兩邊都問**這一格**（號碼＋欄位）：只問號碼，
會連帶結束同一筆寫入沒被看過的其他欄位（提案第 6.6 節第四則；`Counterexample.lean` 的 `dot_seen_loses_unseen`）。
掛在第二則筆記上的格，第二則筆記那一代的刪除也一樣結束它（實作 `rows.ts` `nowOf` 的 `endedByNotes`：兩則筆記各自的刪除與按掉）。 -/
def ended (S : State) (c : Cell) : Prop :=
  (dead S c.gen ∧ (inSeen S c.gen (c.dot, c.unit) ∨ dismissed S (c.dot, c.unit))) ∨
  (dead2 S c.genOther ∧ (inSeen2 S c.genOther (c.dot, c.unit) ∨ dismissed S (c.dot, c.unit)))
instance (S : State) (c : Cell) : Decidable (ended S c) := by unfold ended; infer_instance

/-- 正規化之後還留著。 -/
def keep (S : State) (c : Cell) : Bool := decide (¬ superseded S c ∧ ¬ ended S c ∧ ¬ shadowed S c)

/-- `norm`：只留頭、去掉已結束的、有值的副本在時去掉沒有值的副本。`lives` 與 `dismissals` 不動。 -/
def norm (S : State) : State := { S with cells := S.cells.filter (keep S) }

/-- 三個部分各取聯集（未正規化）。 -/
def union (S T : State) : State :=
  ⟨S.lives ++ T.lives, S.cells ++ T.cells, S.dismissals ++ T.dismissals⟩

/-- 合併＝聯集再正規化。不產生任何新的 `Dot`。 -/
def merge (S T : State) : State := norm (union S T)

/-! ## 本機操作

每一個操作都寫成「要加入的東西 `N`」，做完的狀態是 `apply S N = norm (union S N)`。
新的 `Dot` 由呼叫者給（系統模型 `System.lean` 保證它是新的）。 -/

def apply (S N : State) : State := norm (union S N)

/-- 寫入看過的：同一欄位、同一代（`gen` 與 `genOther`）的每一筆，加上它們看過的。 -/
def sawFor (S : State) (u : UnitName) (g o : Nat) : List Dot :=
  (S.cells.filter (fun h => decide (h.unit = u ∧ h.gen = g ∧ h.genOther = o))).flatMap (fun h => h.dot :: h.saw)

/-- 按掉的格，連同它們看過的、同一欄位的格。 -/
def dismissItems (D : List Cell) : List (Dot × UnitName) :=
  D.flatMap (fun c => (c.dot, c.unit) :: c.saw.map (fun d => (d, c.unit)))

/-- 永久刪除看過的：這一代每一格，加上它們看過的、**同一欄位**的格（和 `dismissItems` 同一個收法）。 -/
def purgeSeen (S : State) (g : Nat) : List (Dot × UnitName) :=
  dismissItems (S.cells.filter (fun c => decide (c.gen = g)))

/-- 第二則筆記的永久刪除看過的：掛在它第 g 代上的每一格（實作：筆記的刪除逐單位記下掛在它上面的列，`holdWhatHangsOnOwnPurge`）。 -/
def purgeSeen2 (S : State) (g : Nat) : List (Dot × UnitName) :=
  dismissItems (S.cells.filter (fun c => decide (c.genOther = g)))

/-- `create`（前提 `¬ alive (life S)`）：建立時給的每個欄位各一格。`parts` 是 1 ＋欄位數。 -/
def createN (S : State) (d : Dot) (fields : List (UnitName × Val)) : State :=
  ⟨[{ dot := d, life := life S + 1, life2 := 0, seen := [], parts := fields.length + 1 }],
   fields.map (fun f =>
     { dot := d, unit := f.1, gen := genOf (life S + 1), genOther := 0, saw := [], val := f.2
       deleted := false, valueless := false, parts := fields.length + 1 }), []⟩

/-- 寫入的內容：一個值，或清空（`deleted`，欄位的墓碑）。清空是普通的寫入，只有檢視讀它。 -/
structure Payload where
  val : Val
  deleted : Bool
deriving DecidableEq, Repr

/-- 一格寫入（前提 `alive (life S)`；`two` 時這一格掛在第二則筆記上，前提 `alive (life2 S)`，`genOther` 是第二則筆記現在的代）。 -/
def cellOf (S : State) (d : Dot) (two : Bool) (n : Nat) (f : UnitName × Payload) : Cell :=
  let o := if two then genOf (life2 S) else 0
  { dot := d, unit := f.1, gen := genOf (life S), genOther := o, saw := sawFor S f.1 (genOf (life S)) o,
    val := f.2.val, deleted := f.2.deleted, valueless := false, parts := n }

/-- `write u v`（前提 `alive (life S)`）。`p.deleted` 是清空。 -/
def writeN (S : State) (d : Dot) (u : UnitName) (p : Payload) (two : Bool) : State :=
  ⟨[], [cellOf S d two 1 (u, p)], []⟩

/-- 一筆交易寫好幾個欄位（例如改名：標題與網址代稱同一個號碼；前提 `alive (life S)`、欄位不重複）。
每一格各自看過同一欄位的頭；`parts` 是欄位數。`writeN` 是只寫一格的特例。只在部分送達的系統（`Partial.lean`）裡用。 -/
def writesN (S : State) (d : Dot) (fields : List (UnitName × Payload)) : State :=
  ⟨[], fields.map (cellOf S d false fields.length), []⟩

/-- `purge`（前提 `alive (life S)`）。 -/
def purgeN (S : State) (d : Dot) : State :=
  ⟨[{ dot := d, life := life S + 1, life2 := 0, seen := purgeSeen S (genOf (life S)), parts := 1 }], [], []⟩

/-- 第二則筆記建立或重建（前提 `¬ alive (life2 S)`）：只看得到它的生命事件。 -/
def create2N (S : State) (d : Dot) : State :=
  ⟨[{ dot := d, life := 0, life2 := life2 S + 1, seen := [], parts := 1 }], [], []⟩

/-- 第二則筆記永久刪除（前提 `alive (life2 S)`）：看過的是掛在它這一代上、這一台握有的格。 -/
def purge2N (S : State) (d : Dot) : State :=
  ⟨[{ dot := d, life := 0, life2 := life2 S + 1, seen := purgeSeen2 S (genOf (life2 S)), parts := 1 }], [], []⟩

/-- `dismiss D` 與 `recover D` 在這一列加的東西相同（前提 `D ⊆ rescue S`）。 -/
def dismissN (d : Dot) (D : List Cell) : State := ⟨[], [], [⟨d, dismissItems D, 1⟩]⟩

/-! ## 檢視（畫面讀這些；合併時不寫回） -/

def existsNow (S : State) : Prop := alive (life S)
instance (S : State) : Decidable (existsNow S) := by unfold existsNow; infer_instance

def currentGen (S : State) : Nat := genOf (life S)

def currentGen2 (S : State) : Nat := genOf (life2 S)

/-- 第二則筆記現在存在。 -/
def existsNow2 (S : State) : Prop := alive (life2 S)
instance (S : State) : Decidable (existsNow2 S) := by unfold existsNow2; infer_instance

/-- 掛在第二則筆記上的格，只在第二則筆記活著、而且是它寫的那一代時顯示（`rows.ts` `nowOf` 的 `current`）。
筆記的父層也是這一條（擁有者 2026-12-09，#2547、#2357）：父層指的那一代結束了，就不顯示（子筆記在最上層）。 -/
def heads (S : State) (u : UnitName) : List Cell :=
  (norm S).cells.filter (fun c => decide (c.unit = u ∧ c.gen = currentGen S ∧ alive (life S) ∧
    (c.genOther = 0 ∨ (c.genOther = currentGen2 S ∧ alive (life2 S)))))

/-- 死掉的代（這一列的，或掛著的第二則筆記的）裡，刪的人沒看過、人也還沒處理的寫入。 -/
def rescue (S : State) : List Cell :=
  (norm S).cells.filter (fun c => decide (dead S c.gen ∨ dead2 S c.genOther))

/-- 比它那一代的建立先到的寫入（這一列的，或第二則筆記的）。 -/
def pending (S : State) : List Cell :=
  (norm S).cells.filter (fun c => decide (c.gen > currentGen S ∨ c.genOther > currentGen2 S))

/-! ## 集合意義上的相等與包含 -/

/-- 三個部分的元素相同。 -/
def Same (S T : State) : Prop :=
  (∀ e, e ∈ S.lives ↔ e ∈ T.lives) ∧ (∀ c, c ∈ S.cells ↔ c ∈ T.cells) ∧
  (∀ x, x ∈ S.dismissals ↔ x ∈ T.dismissals)

infix:50 " ≈ₛ " => Same

/-- 三個部分各自包含。 -/
def Sub (S T : State) : Prop :=
  (∀ e ∈ S.lives, e ∈ T.lives) ∧ (∀ c ∈ S.cells, c ∈ T.cells) ∧
  (∀ x ∈ S.dismissals, x ∈ T.dismissals)

end Onden
