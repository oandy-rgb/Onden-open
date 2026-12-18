/-
定理 4、5，以及定理 6 只看一份狀態的那一半。這幾條都不需要 `WF`：直接由檢視的定義得到。
-/
import Onden.Lemmas

namespace Onden

theorem heads_sub {S : State} {u c} (h : c ∈ heads S u) : c ∈ (norm S).cells :=
  (List.mem_filter.mp h).1
theorem rescue_sub {S : State} {c} (h : c ∈ rescue S) : c ∈ (norm S).cells :=
  (List.mem_filter.mp h).1
theorem pending_sub {S : State} {c} (h : c ∈ pending S) : c ∈ (norm S).cells :=
  (List.mem_filter.mp h).1

/-- 定理 4：舊一代的寫入不會是新一代的頭。 -/
theorem old_gen_not_head (S : State) (u : UnitName) (c : Cell) (h : c.gen < currentGen S) :
    c ∉ heads S u := by
  intro hc
  have := (List.mem_filter.mp hc).2
  simp at this
  omega

/-- 刪的人看過，那一代就一定死了。 -/
theorem dead_of_inSeen {S : State} {g d} (h : inSeen S g d) : dead S g := by
  obtain ⟨e, he, hl, _⟩ := h
  unfold dead; rw [← hl]; exact le_life he

/-- 定理 5a：刪的人看過的寫入，不在任何檢視裡。 -/
theorem seen_is_gone (S : State) (c : Cell) (h : inSeen S c.gen (c.dot, c.unit)) :
    (∀ u, c ∉ heads S u) ∧ c ∉ rescue S ∧ c ∉ pending S := by
  have hgone : c ∉ (norm S).cells := fun hc =>
    (mem_norm_cells.mp hc).2.2.1 (Or.inl ⟨dead_of_inSeen h, Or.inl h⟩)
  exact ⟨fun _ hc => hgone (heads_sub hc), fun hc => hgone (rescue_sub hc),
    fun hc => hgone (pending_sub hc)⟩

/-- 第二則筆記的刪的人看過，第二則筆記那一代就一定死了。 -/
theorem dead2_of_inSeen2 {S : State} {g d} (hg : 1 ≤ g) (h : inSeen2 S g d) : dead2 S g := by
  obtain ⟨e, he, hl, _⟩ := h
  exact ⟨hg, by rw [← hl]; exact le_maxLife2 he⟩

/-- 定理 5a 的第二則筆記版：掛在第二則筆記上的格，第二則筆記那一代的刪除看過它，它就不在任何檢視裡。 -/
theorem seen2_is_gone (S : State) (c : Cell) (hg : 1 ≤ c.genOther)
    (h : inSeen2 S c.genOther (c.dot, c.unit)) :
    (∀ u, c ∉ heads S u) ∧ c ∉ rescue S ∧ c ∉ pending S := by
  have hgone : c ∉ (norm S).cells := fun hc =>
    (mem_norm_cells.mp hc).2.2.1 (Or.inr ⟨dead2_of_inSeen2 hg h, Or.inl h⟩)
  exact ⟨fun _ hc => hgone (heads_sub hc), fun hc => hgone (rescue_sub hc),
    fun hc => hgone (pending_sub hc)⟩

/-- 定理 5b：刪的人沒看過、沒被同一欄位更新的寫入蓋掉、人也沒處理過這一格的寫入，一定在救回清單裡。 -/
theorem unseen_is_rescued (S : State) (c : Cell) (hc : c ∈ S.cells)
    (hdead : dead S c.gen ∨ dead2 S c.genOther)
    (hns : ¬ inSeen S c.gen (c.dot, c.unit)) (hns2 : ¬ inSeen2 S c.genOther (c.dot, c.unit))
    (hnd : ¬ dismissed S (c.dot, c.unit))
    (hnsup : ¬ superseded S c) (hnsh : ¬ shadowed S c) : c ∈ rescue S := by
  refine List.mem_filter.mpr ⟨mem_norm_cells.mpr ⟨hc, hnsup, ?_, hnsh⟩, by simpa using hdead⟩
  rintro (⟨_, h | h⟩ | ⟨_, h | h⟩)
  · exact hns h
  · exact hnd h
  · exact hns2 h
  · exact hnd h

/-- 有值勝過無值：同一筆寫入有值的那份在狀態裡時，沒有值的副本不在正規化後的狀態裡（不在任何檢視裡）。
不論先收到哪一份：合併交換（`merge_comm`），所以兩種到達順序結果相同。 -/
theorem valued_wins {S : State} {c : Cell} (hc : c ∈ S.cells) (hv : c.valueless = false) :
    c.bare ∉ (norm S).cells :=
  fun h => (mem_norm_cells.mp h).2.2.2 ⟨rfl, c, hc, hv, (bare_bare c).symm⟩

/-- 清空是一筆普通的寫入：一格被取代、被結束，與它寫的是值還是清空無關（`norm` 與合併不讀 `val`、`deleted`）。 -/
theorem cleared_is_ordinary (S : State) (c : Cell) (v : Val) (del : Bool) :
    (superseded S { c with val := v, deleted := del } ↔ superseded S c) ∧
      (ended S { c with val := v, deleted := del } ↔ ended S c) :=
  ⟨Iff.rfl, Iff.rfl⟩

/-- 定理 6 的前半（只看一份狀態）：第 g 代死了、現在又存在，就一定有一個代數比 2g 大的建立紀錄，
而且現在的代數就是它的代數。後半（那次建立是在已經知道刪除的狀態上做的）在 `System.lean`。 -/
theorem alive_after_dead (S : State) (g : Nat) (hd : dead S g) (hx : existsNow S) :
    ∃ e ∈ S.lives, e.life % 2 = 1 ∧ 2 * g < e.life ∧ e.life = life S := by
  unfold existsNow alive at hx
  unfold dead at hd
  rcases maxLife_mem S.lives with h0 | ⟨e, he, hl⟩
  · unfold life at hx; rw [h0] at hx; simp at hx
  · unfold life at hx hd
    refine ⟨e, he, by rw [hl]; exact hx, ?_, hl⟩
    rw [hl]
    -- 2g ≤ life 而 life 是奇數，所以 2g < life
    omega

end Onden
