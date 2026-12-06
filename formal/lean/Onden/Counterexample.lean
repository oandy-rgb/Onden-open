/-
為什麼「按掉」要連同看過的寫入一起記：照提案初稿的 `dismiss`（只記按的那幾格），結合律不成立。
README「發現」一節的五步情境，用模型自己的操作做出三份狀態，由 Lean 直接算出兩種合併順序的結果。
-/
import Onden.Join

namespace Onden.Counterexample

/-- 初稿的按掉：只記按的那幾格，不含它們看過的。 -/
def dismissN₀ (d : Dot) (D : List Cell) : State := ⟨[], [], [⟨d, D.map (fun c => (c.dot, c.unit))⟩]⟩

def A1 : Dot := ⟨"甲", 1⟩
def A2 : Dot := ⟨"甲", 2⟩
def B1 : Dot := ⟨"乙", 1⟩
def C1 : Dot := ⟨"丙", 1⟩
def C2 : Dot := ⟨"丙", 2⟩

/-- 1. 甲建立（第 1 代），乙、丙都收到。 -/
def created : State := apply State.empty (createN State.empty A1 [("標題", "t0")])
/-- 2. 乙改標題（寫入 b）。 -/
def bSt : State := apply created (writeN created B1 "標題" "b")
/-- 丙收到 b，在它之上再改一次（寫入 c）。 -/
def cSt : State := apply bSt (writeN bSt C1 "標題" "c")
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
  have hb : (⟨B1, "標題", 1, [A1], "b"⟩ : Cell) ∈ (merge bobAfter (merge carolAfter₀ carolBefore)).cells := by
    decide
  have hn : (⟨B1, "標題", 1, [A1], "b"⟩ : Cell) ∉ (merge (merge bobAfter carolAfter₀) carolBefore).cells := by
    decide
  exact hn ((h.2.1 _).mpr hb)

/-- 同一個情境，已採用的修正：兩種順序都得到空的救回清單。 -/
example : (rescue (merge (merge bobAfter carolAfter) carolBefore)).map (·.val) = [] := by decide
example : (rescue (merge bobAfter (merge carolAfter carolBefore))).map (·.val) = [] := by decide

end Onden.Counterexample
