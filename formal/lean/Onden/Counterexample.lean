/-
兩個反例，都是「照舊寫法，性質不成立」，用模型自己的操作做出狀態，由 Lean 直接算：

1. 為什麼「按掉」要連同看過的寫入一起記：照提案初稿的 `dismiss`（只記按的那幾格），結合律不成立。
   README「發現」一節的五步情境（`original_dismiss_not_assoc`）。
2. 為什麼刪除的 `seen` 要記「號碼＋欄位」：只記號碼時，只送一部分就做得出「刪的人沒收到的格默默不見」
   （提案第 6.6 節第四則；`dot_seen_loses_unseen`）。
3. #2357（三台發散，「emptied columns included」）的最小形狀：指向另一則筆記的欄位（筆記的父層、連結），
   被指的筆記永久刪除又以同一個 id 重建。舊做法在收到時把外鍵清空（依到達順序寫回），三台永遠不同（`fk_empty_diverges`）；
   修正後（#2486、migration 297：寫入帶被指那一則的代，`genOther`）是 join，三台相同、都不顯示舊一代的父層（`parent_gen_converges`）。
-/
import Onden.Join

namespace Onden.Counterexample

/-- 初稿的按掉：只記按的那幾格，不含它們看過的。 -/
def dismissN₀ (d : Dot) (D : List Cell) : State := ⟨[], [], [⟨d, D.map (fun c => (c.dot, c.unit)), 1⟩]⟩

def A1 : Dot := ⟨"甲", 1⟩
def A2 : Dot := ⟨"甲", 2⟩
def B1 : Dot := ⟨"乙", 1⟩
def C1 : Dot := ⟨"丙", 1⟩
def C2 : Dot := ⟨"丙", 2⟩

/-- 1. 甲建立（第 1 代），乙、丙都收到。 -/
def created : State := apply State.empty (createN State.empty A1 [("標題", "t0")])
/-- 2. 乙改標題（寫入 b）。 -/
def bSt : State := apply created (writeN created B1 "標題" ⟨"b", false⟩ false)
/-- 丙收到 b，在它之上再改一次（寫入 c）。 -/
def cSt : State := apply bSt (writeN bSt C1 "標題" ⟨"c", false⟩ false)
/-- 3. 甲沒收到 b、c，就永久刪除。 -/
def purged : State := apply created (purgeN created A2)
/-- 4. 乙收到刪除：b 進救回。 -/
def bobAfter : State := merge bSt purged
/-- 丙收到刪除：c 進救回（b 已被 c 取代）。 -/
def carolBefore : State := merge cSt purged
/-- 5. 丙對 c 按「不要了」：初稿的寫法。 -/
def carolAfter₀ : State := apply carolBefore (dismissN₀ C2 (rescue carolBefore))
/-- 同一步，已採用的修正。 -/
def carolAfter : State := apply carolBefore (dismissN C2 (rescue carolBefore))

/-- 第 4 步之後，乙的救回清單是 b、丙的是 c。 -/
example : (rescue bobAfter).map (·.val) = ["b"] := by decide
example : (rescue carolBefore).map (·.val) = ["c"] := by decide

/-- 初稿：先合乙與丙（按了之後），再合丙（按之前）→ 救回清單是空的。 -/
example : (rescue (merge (merge bobAfter carolAfter₀) carolBefore)).map (·.val) = [] := by decide
/-- 初稿：先合丙的兩份，再合乙 → 救回清單裡有 b。 -/
example : (rescue (merge bobAfter (merge carolAfter₀ carolBefore))).map (·.val) = ["b"] := by decide

/-- 反例：照初稿，合併不滿足結合律（兩種順序的結果連「元素相同」都不成立）。 -/
theorem original_dismiss_not_assoc :
    ¬ (merge (merge bobAfter carolAfter₀) carolBefore ≈ₛ merge bobAfter (merge carolAfter₀ carolBefore)) := by
  intro h
  have hb : (⟨B1, "標題", 1, 0, [A1], "b", false, false, 1⟩ : Cell) ∈ (merge bobAfter (merge carolAfter₀ carolBefore)).cells := by
    decide
  have hn : (⟨B1, "標題", 1, 0, [A1], "b", false, false, 1⟩ : Cell) ∉ (merge (merge bobAfter carolAfter₀) carolBefore).cells := by
    decide
  exact hn ((h.2.1 _).mpr hb)

/-- 同一個情境，已採用的修正：兩種順序都得到空的救回清單。 -/
example : (rescue (merge (merge bobAfter carolAfter) carolBefore)).map (·.val) = [] := by decide
example : (rescue (merge bobAfter (merge carolAfter carolBefore))).map (·.val) = [] := by decide

/-! ## 反例 2：刪除的 `seen` 只記號碼（2026-12-04 以前的寫法），部分送達下沒看過的格默默不見

舊寫法的 `seen` 是 `{c.dot} ∪ c.saw`（只有號碼），正好是現行 `purgeSeen` 每一對的第一個分量，
所以舊模型只要把 `ended` 改成「號碼在 `seen` 的第一個分量裡」：`purgeN` 照用，兩版做出同一筆刪除。 -/

/-- 舊寫法：第 g 代某一次刪除看過號碼 `d`（不問欄位）。 -/
def inSeenDot (S : State) (g : Nat) (d : Dot) : Prop := ∃ e ∈ S.lives, e.life = 2 * g ∧ ∃ p ∈ e.seen, p.1 = d
instance (S : State) (g : Nat) (d : Dot) : Decidable (inSeenDot S g d) := by unfold inSeenDot; infer_instance

def ended₀ (S : State) (c : Cell) : Prop :=
  dead S c.gen ∧ (inSeenDot S c.gen c.dot ∨ dismissed S (c.dot, c.unit))
instance (S : State) (c : Cell) : Decidable (ended₀ S c) := by unfold ended₀; infer_instance

def norm₀ (S : State) : State :=
  { S with cells := S.cells.filter (fun c => decide (¬ superseded S c ∧ ¬ ended₀ S c ∧ ¬ shadowed S c)) }
def merge₀ (S T : State) : State := norm₀ (union S T)
def rescue₀ (S : State) : List Cell := (norm₀ S).cells.filter (fun c => decide (dead S c.gen))

namespace DotSeen

def a1 : Dot := ⟨"a", 1⟩
def b1 : Dot := ⟨"b", 1⟩
def c1 : Dot := ⟨"c", 1⟩
def b2 : Dot := ⟨"b", 2⟩

/-- a、b 互不知情各建立一次（同一代，各有標題與網址代稱）。 -/
def aSt : State := apply State.empty (createN State.empty a1 [("title", "ta"), ("slug", "sa")])
def bSt : State := apply State.empty (createN State.empty b1 [("title", "tb"), ("slug", "sb")])
/-- c 收到 a 的整份，改網址代稱（`saw` 含 a:1）。 -/
def cGot : State := merge State.empty aSt
def cSt : State := apply cGot (writeN cGot c1 "slug" ⟨"s1", false⟩ false)
/-- c 的那一格（只送這一個元素）。 -/
def cSlug : State := ⟨[], cSt.cells.filter (fun c => c.dot == c1), []⟩
/-- a 的標題那一格：b 從沒收到它。 -/
def aTitle : Cell := ⟨a1, "title", 1, 0, [], "ta", false, false, 3⟩

/-- 舊寫法：b 只收到 c 的網址代稱那一格就永久刪除，a 再收到 b 的整份。 -/
def bGot₀ : State := merge₀ bSt cSlug
def bPurged₀ : State := norm₀ (union bGot₀ (purgeN bGot₀ b2))
def aFinal₀ : State := merge₀ aSt bPurged₀
/-- 同一串，現行寫法（`seen` 記號碼＋欄位）。 -/
def bGot : State := merge bSt cSlug
def bPurged : State := apply bGot (purgeN bGot b2)
def aFinal : State := merge aSt bPurged

/-- b 刪除時沒握有 a 的標題：它收到過的只有自己的建立和 c 的那一格。 -/
example : aTitle ∉ (union bSt cSlug).cells := by decide
example : aTitle ∈ aSt.cells := by decide

/-- 反例：舊寫法下，a 的標題在 a 收到過的裡、沒被取代、b 沒看過它（b 刪除前收到過的沒有它）、也沒人按掉，
那一代已死，最後卻不在 a 的狀態裡，也不在救回清單裡：默默不見。現行寫法下，它在 a 的救回清單裡（性質 5b）。 -/
theorem dot_seen_loses_unseen :
    aTitle ∉ (union bSt cSlug).cells ∧ aTitle ∈ (union aSt bPurged₀).cells ∧
      ¬ superseded (union aSt bPurged₀) aTitle ∧
      ¬ dismissed (union aSt bPurged₀) (aTitle.dot, aTitle.unit) ∧
      dead (union aSt bPurged₀) aTitle.gen ∧
      aTitle ∉ aFinal₀.cells ∧ aTitle ∉ rescue₀ aFinal₀ ∧
      aTitle ∈ rescue aFinal := by
  decide

/-- 整個救回清單：舊寫法是空的，現行寫法只有 a 的標題（b 刪的那一代裡，b 自己的兩格與 c 的那一格 b 都看過）。 -/
example : (rescue₀ aFinal₀).map (·.val) = [] := by decide
example : (rescue aFinal).map (·.val) = ["ta"] := by decide

end DotSeen

/-! ## 反例 3：#2357，被指的筆記刪除又以同一個 id 重建

K（這一列）有一個父層欄位指向 P（第二則筆記）。A 永久刪除 P；B 還不知道，在 P 底下建 K（父層＝P）；
A 先收到 K，再以同一個 id 重建 P；B、C 之後收到 A 的刪除與重建（K 的格子它們本來就有）。
* 舊做法：父層不帶 P 的代（`genOther = 0`），A 收到 K 時 P 不在，就把父層清空（同一個標記、值改成空：合併時寫回）。
  結果 A 的 K 在最上層，B、C 的 K 在重建的 P 底下，之後不會再變一致。
* 修正後：父層帶寫的當下 P 是第幾代（`genOther = 1`），合併只做聯集與正規化；P 的第 1 代死了，每一台都不顯示這個父層
  （K 在最上層），三台狀態相同。 -/

namespace Parent2357

def a1 : Dot := ⟨"A", 1⟩
def a2 : Dot := ⟨"A", 2⟩
def a3 : Dot := ⟨"A", 3⟩
def b1 : Dot := ⟨"B", 1⟩
def b2 : Dot := ⟨"B", 2⟩

/-- A 建立 P（第 1 代），每一台都收到。 -/
def pMade : State := apply State.empty (create2N State.empty a1)
/-- B 建立 K，在 P 底下（父層掛在 P 上；`two` 是修正後帶 P 的代，舊做法不帶）。 -/
def bMadeK : State := apply pMade (createN pMade b1 [("title", "K")])
def bParent (two : Bool) : State := apply bMadeK (writeN bMadeK b2 "parent" ⟨"P", false⟩ two)
/-- A 永久刪除 P（沒看過 K）。 -/
def aPurged : State := apply pMade (purge2N pMade a2)

/-- B、C 之後只收到 A 的生命事件（P 的刪除與重建）：K 的格子是它們自己寫的或早就收到的。 -/
def onlyLives (S : State) : State := ⟨S.lives, [], []⟩

/-- 修正後：A 收到 B 的整份（含 K），再重建 P；B 收到 A 的生命事件；C 先收到 B、再收到 A 的生命事件。 -/
def aGot : State := merge aPurged (bParent true)
def aFinal : State := apply aGot (create2N aGot a3)
def bFinal : State := merge (bParent true) (onlyLives aFinal)
def cFinal : State := merge (merge State.empty (bParent true)) (onlyLives aFinal)

/-- 修正後：三台狀態相同（元素相同），父層在每一台都不是頭（K 在最上層），P 在每一台都活著（第 2 代）。 -/
theorem parent_gen_converges :
    aFinal ≈ₛ bFinal ∧ bFinal ≈ₛ cFinal ∧
      heads aFinal "parent" = [] ∧ heads bFinal "parent" = [] ∧ heads cFinal "parent" = [] ∧
      existsNow2 aFinal ∧ existsNow2 bFinal ∧ existsNow2 cFinal :=
  ⟨same_of_check (by decide), same_of_check (by decide), by decide, by decide, by decide,
    by decide, by decide, by decide⟩

/-- 舊做法：收到時被指的那一列不在，就把那一欄清空（同一個標記，值改成空）。這是合併時依到達順序寫回，不是 join。 -/
def fkEmpty (T : State) : State :=
  { T with cells := T.cells.map (fun c => if c.unit = "parent" then { c with val := "", deleted := true } else c) }
def arriveOld (S T : State) : State := if alive (life2 S) then merge S T else merge S (fkEmpty T)

def aGot₀ : State := arriveOld aPurged (bParent false)
def aFinal₀ : State := apply aGot₀ (create2N aGot₀ a3)
def bFinal₀ : State := merge (bParent false) (onlyLives aFinal₀)
def cFinal₀ : State := merge (merge State.empty (bParent false)) (onlyLives aFinal₀)

/-- 反例（#2357 的形狀）：舊做法下三台收到的是同一批寫入（同一組號碼），A 顯示的父層是空的（K 在最上層），
B、C 顯示 P（K 在重建的 P 底下），之後不會再變一致。 -/
theorem fk_empty_diverges :
    (aFinal₀.cells.map (fun c => (c.dot, c.unit))) = (bFinal₀.cells.map (fun c => (c.dot, c.unit))) ∧
      (heads aFinal₀ "parent").map (fun c => (c.dot, c.deleted)) = [(b2, true)] ∧
      (heads bFinal₀ "parent").map (fun c => (c.dot, c.val)) = [(b2, "P")] ∧
      (heads cFinal₀ "parent").map (fun c => (c.dot, c.val)) = [(b2, "P")] := by
  decide

end Parent2357

end Onden.Counterexample
