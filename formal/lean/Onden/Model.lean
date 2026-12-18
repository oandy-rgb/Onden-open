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
`parts`：同一個號碼一共寫了幾個元素（提案第 2.11 節；只給「收齊才算」用，`merge`、`norm`、檢視都不讀）。 -/
structure LifeEvent where
  dot : Dot
  life : Nat
  seen : List (Dot × UnitName)
  parts : Nat
deriving DecidableEq, Repr

/-- 一筆欄位寫入：寫在第幾代、寫的時候看過同一欄位同一代的哪些寫入。 -/
structure Cell where
  dot : Dot
  unit : UnitName
  gen : Nat
  saw : List Dot
  val : Val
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

/-- 同一欄位、同一代裡，有一筆寫入看過 `c`。 -/
def superseded (S : State) (c : Cell) : Prop :=
  ∃ c' ∈ S.cells, c'.unit = c.unit ∧ c'.gen = c.gen ∧ c.dot ∈ c'.saw
instance (S : State) (c : Cell) : Decidable (superseded S c) := by unfold superseded; infer_instance

/-- `p ∈ dismissed S` -/
def dismissed (S : State) (p : Dot × UnitName) : Prop := ∃ e ∈ S.dismissals, p ∈ e.items
instance (S : State) (p : Dot × UnitName) : Decidable (dismissed S p) := by unfold dismissed; infer_instance

/-- 被它那一代的刪除結束，或人已處理過這一格。兩邊都問**這一格**（號碼＋欄位）：只問號碼，
會連帶結束同一筆寫入沒被看過的其他欄位（提案第 6.6 節第四則；`Counterexample.lean` 的 `dot_seen_loses_unseen`）。 -/
def ended (S : State) (c : Cell) : Prop :=
  dead S c.gen ∧ (inSeen S c.gen (c.dot, c.unit) ∨ dismissed S (c.dot, c.unit))
instance (S : State) (c : Cell) : Decidable (ended S c) := by unfold ended; infer_instance

/-- 正規化之後還留著。 -/
def keep (S : State) (c : Cell) : Bool := decide (¬ superseded S c ∧ ¬ ended S c)

/-- `norm`：只留頭、去掉已結束的。`lives` 與 `dismissals` 不動。 -/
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

/-- 寫入看過的：同一欄位、同一代的每一筆，加上它們看過的。 -/
def sawFor (S : State) (u : UnitName) (g : Nat) : List Dot :=
  (S.cells.filter (fun h => decide (h.unit = u ∧ h.gen = g))).flatMap (fun h => h.dot :: h.saw)

/-- 按掉的格，連同它們看過的、同一欄位的格。 -/
def dismissItems (D : List Cell) : List (Dot × UnitName) :=
  D.flatMap (fun c => (c.dot, c.unit) :: c.saw.map (fun d => (d, c.unit)))

/-- 永久刪除看過的：這一代每一格，加上它們看過的、**同一欄位**的格（和 `dismissItems` 同一個收法）。 -/
def purgeSeen (S : State) (g : Nat) : List (Dot × UnitName) :=
  dismissItems (S.cells.filter (fun c => decide (c.gen = g)))

/-- `create`（前提 `¬ alive (life S)`）：建立時給的每個欄位各一格。`parts` 是 1 ＋欄位數。 -/
def createN (S : State) (d : Dot) (fields : List (UnitName × Val)) : State :=
  ⟨[⟨d, life S + 1, [], fields.length + 1⟩],
   fields.map (fun f => ⟨d, f.1, genOf (life S + 1), [], f.2, fields.length + 1⟩), []⟩

/-- `write u v`（前提 `alive (life S)`）。 -/
def writeN (S : State) (d : Dot) (u : UnitName) (v : Val) : State :=
  ⟨[], [⟨d, u, genOf (life S), sawFor S u (genOf (life S)), v, 1⟩], []⟩

/-- 一筆交易寫好幾個欄位（例如改名：標題與網址代稱同一個號碼；前提 `alive (life S)`、欄位不重複）。
每一格各自看過同一欄位的頭；`parts` 是欄位數。`writeN` 是只寫一格的特例。只在部分送達的系統（`Partial.lean`）裡用。 -/
def writesN (S : State) (d : Dot) (fields : List (UnitName × Val)) : State :=
  ⟨[], fields.map (fun f => ⟨d, f.1, genOf (life S), sawFor S f.1 (genOf (life S)), f.2, fields.length⟩), []⟩

/-- `purge`（前提 `alive (life S)`）。 -/
def purgeN (S : State) (d : Dot) : State :=
  ⟨[⟨d, life S + 1, purgeSeen S (genOf (life S)), 1⟩], [], []⟩

/-- `dismiss D` 與 `recover D` 在這一列加的東西相同（前提 `D ⊆ rescue S`）。 -/
def dismissN (d : Dot) (D : List Cell) : State := ⟨[], [], [⟨d, dismissItems D, 1⟩]⟩

/-! ## 檢視（畫面讀這些；合併時不寫回） -/

def existsNow (S : State) : Prop := alive (life S)
instance (S : State) : Decidable (existsNow S) := by unfold existsNow; infer_instance

def currentGen (S : State) : Nat := genOf (life S)

def heads (S : State) (u : UnitName) : List Cell :=
  (norm S).cells.filter (fun c => decide (c.unit = u ∧ c.gen = currentGen S ∧ alive (life S)))

def rescue (S : State) : List Cell := (norm S).cells.filter (fun c => decide (dead S c.gen))

def pending (S : State) : List Cell := (norm S).cells.filter (fun c => decide (c.gen > currentGen S))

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
