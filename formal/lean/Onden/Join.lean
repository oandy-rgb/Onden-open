/-
定理 1（合併是 join）與它的關鍵引理 `absorb`：`norm (X ∪ norm Y) = norm (X ∪ Y)`。

`absorb` 需要的前提寫成 `WF U`：所有曾經出現過的寫入（宇宙 `U`）滿足的四條性質。
它們由「狀態只由本機操作與合併產生」保證，證明在 `System.lean`（`Inv` 的 `wf`）。
-/
import Onden.Lemmas

namespace Onden

/-- 宇宙 `U`（每一台曾經做出的每一筆）滿足的性質。 -/
structure WF (U : State) : Prop where
  /-- 看過一筆，就看過那一筆看過的全部（同一欄位、同一代）。 -/
  sawTrans : ∀ x ∈ U.cells, ∀ y ∈ U.cells, x.unit = y.unit → x.gen = y.gen → x.dot ∈ y.saw →
    ∀ d ∈ x.saw, d ∈ y.saw
  /-- 沒有一筆看過自己。 -/
  acyclic : ∀ x ∈ U.cells, x.dot ∉ x.saw
  /-- 永久刪除看過一筆，就看過那一筆看過的全部（`purge` 的 `seen` 收的是頭加上它們的 `saw`）。 -/
  seenClosed : ∀ e ∈ U.lives, ∀ x ∈ U.cells, e.life = 2 * x.gen → (x.dot, x.unit) ∈ e.seen →
    ∀ d ∈ x.saw, (d, x.unit) ∈ e.seen
  /-- 按掉一格，就按掉那一格看過的同一欄位的格（已採用的修正）。 -/
  dismissClosed : ∀ e ∈ U.dismissals, ∀ x ∈ U.cells, (x.dot, x.unit) ∈ e.items →
    ∀ d ∈ x.saw, (d, x.unit) ∈ e.items

/-- 被取代的一筆，一路往上一定找得到一個沒被取代的（頭），而且它也看過這一筆。 -/
theorem descent {U Y : State} (hU : WF U) (hY : ∀ x ∈ Y.cells, x ∈ U.cells) {c : Cell}
    (hs : superseded Y c) :
    ∃ h ∈ Y.cells, h.unit = c.unit ∧ h.gen = c.gen ∧ c.dot ∈ h.saw ∧ ¬ superseded Y h := by
  let P : Cell → Prop := fun h => h.unit = c.unit ∧ h.gen = c.gen ∧ c.dot ∈ h.saw
  let M := Y.cells.filter (fun h => decide (P h))
  let f : Cell → Nat := fun z => cnt (fun w => w.unit = c.unit ∧ w.gen = c.gen ∧ w.dot ∈ z.saw) Y.cells
  obtain ⟨c', hc', hP'⟩ := hs
  have hM : M ≠ [] := by
    intro h
    have : c' ∈ M := List.mem_filter.mpr ⟨hc', by simpa [P] using hP'⟩
    rw [h] at this; simp at this
  obtain ⟨h, hhM, hmax⟩ := exists_max f M hM
  have hh := List.mem_filter.mp hhM
  have hPh : P h := by simpa using hh.2
  refine ⟨h, hh.1, hPh.1, hPh.2.1, hPh.2.2, ?_⟩
  rintro ⟨h2, hh2, hu, hg, hd⟩
  have hsub := hU.sawTrans h (hY h hh.1) h2 (hY h2 hh2) hu.symm hg.symm hd
  have hP2 : P h2 := ⟨hu.trans hPh.1, hg.trans hPh.2.1, hsub _ hPh.2.2⟩
  have hM2 : h2 ∈ M := List.mem_filter.mpr ⟨hh2, by simpa using hP2⟩
  have hlt : f h < f h2 := by
    apply cnt_lt
    · intro w _ hw; exact ⟨hw.1, hw.2.1, hsub _ hw.2.2⟩
    · exact ⟨h, hh.1, ⟨hPh.1, hPh.2.1, hd⟩, fun hw => hU.acyclic h (hY h hh.1) hw.2.2⟩
  have := hmax h2 hM2
  omega

/-- 關鍵引理：先把 `Y` 正規化再合，和直接合，結果相同。
`Y` 被去掉的格子，它們的見證（頭、刪除的 `seen`、按掉的 `items`）都還在。 -/
theorem absorb {U X Y : State} (hU : WF U) (hY : Sub Y U) :
    norm (union X (norm Y)) ≈ₛ norm (union X Y) := by
  have hl : ∀ e, e ∈ (union X (norm Y)).lives ↔ e ∈ (union X Y).lives := fun _ => Iff.rfl
  have hd : ∀ x, x ∈ (union X (norm Y)).dismissals ↔ x ∈ (union X Y).dismissals := fun _ => Iff.rfl
  refine ⟨fun _ => Iff.rfl, fun c => ?_, fun _ => Iff.rfl⟩
  rw [mem_norm_cells, mem_norm_cells, ended_congr hl hd]
  simp only [union_cells, List.mem_append]
  have hYU : ∀ x ∈ Y.cells, x ∈ U.cells := hY.2.1
  have hXY : ∀ x ∈ (union X (norm Y)).cells, x ∈ (union X Y).cells := by
    intro x hx
    simp only [union_cells, List.mem_append] at hx ⊢
    exact hx.imp id (fun h => (mem_norm_cells.mp h).1)
  constructor
  · rintro ⟨hmem, hns, hne⟩
    refine ⟨hmem.imp id (fun h => (mem_norm_cells.mp h).1), ?_, hne⟩
    rintro ⟨c', hc', hu, hg, hdot⟩
    simp only [union_cells, List.mem_append] at hc'
    rcases hc' with hc' | hc'
    · exact hns ⟨c', by simp [hc'], hu, hg, hdot⟩
    · -- `c'` 在 `Y` 裡：往上找到 `Y` 的頭 `h`
      obtain ⟨h, hhY, hu', hg', hdot', hnsh⟩ :=
        descent hU hYU (c := c) ⟨c', hc', hu, hg, hdot⟩
      by_cases heh : ended Y h
      · -- `h` 被結束了：結束 `h` 的紀錄也結束 `c`
        apply hne
        have hlY : ∀ e ∈ Y.lives, e ∈ (union X Y).lives := fun e he => List.mem_append_right _ he
        have hdY : ∀ x ∈ Y.dismissals, x ∈ (union X Y).dismissals :=
          fun x hx => List.mem_append_right _ hx
        obtain ⟨hdead, hwhy⟩ := heh
        refine ⟨by rw [← hg']; exact dead_mono hlY hdead, ?_⟩
        rcases hwhy with ⟨e, he, hel, hes⟩ | ⟨e, he, hei⟩
        · left
          have := hU.seenClosed e (hY.1 e he) h (hYU h hhY) hel hes _ hdot'
          rw [hu'] at this
          exact ⟨e, hlY e he, by rw [← hg']; exact hel, this⟩
        · right
          have := hU.dismissClosed e (hY.2.2 e he) h (hYU h hhY) hei _ hdot'
          rw [hu'] at this
          exact ⟨e, hdY e he, this⟩
      · exact hns ⟨h, by simp [mem_norm_cells, hhY, hnsh, heh], hu', hg', hdot'⟩
  · rintro ⟨hmem, hns, hne⟩
    refine ⟨?_, fun hs => hns (superseded_mono hXY hs), hne⟩
    rcases hmem with h | h
    · exact Or.inl h
    · refine Or.inr (mem_norm_cells.mpr ⟨h, fun hs => hns (superseded_mono ?_ hs), fun he => hne ?_⟩)
      · intro x hx; simp [hx]
      · exact ended_mono (fun e he => List.mem_append_right _ he)
          (fun x hx => List.mem_append_right _ hx) he

theorem absorb_left {U X Y : State} (hU : WF U) (hY : Sub Y U) :
    norm (union (norm Y) X) ≈ₛ norm (union Y X) :=
  (norm_congr (union_comm _ _)).trans ((absorb hU hY).trans (norm_congr (union_comm _ _)))

/-- 正規化兩次和一次相同。 -/
theorem norm_norm {U Y : State} (hU : WF U) (hY : Sub Y U) : norm (norm Y) ≈ₛ norm Y := by
  have h1 : norm (union State.empty (norm Y)) ≈ₛ norm (union State.empty Y) := absorb hU hY
  have he : ∀ Z : State, union State.empty Z ≈ₛ Z := fun Z =>
    ⟨fun _ => by simp [union, State.empty], fun _ => by simp [union, State.empty],
     fun _ => by simp [union, State.empty]⟩
  exact (norm_congr (he _)).symm.trans (h1.trans (norm_congr (he _)))

/-! ## 定理 1 -/

/-- 定理 1a：交換律。不需要任何前提。 -/
theorem merge_comm (S T : State) : merge S T ≈ₛ merge T S := norm_congr (union_comm S T)

/-- 定理 1b：冪等律（`S` 已正規化）。不需要任何前提。 -/
theorem merge_idem (S : State) (hS : norm S ≈ₛ S) : merge S S ≈ₛ S :=
  (norm_congr (union_self S)).trans hS

/-- 定理 1c：結合律。前提：三份都只含宇宙 `U` 裡的東西，`U` 滿足 `WF`
（`System.lean` 證明：由操作與合併產生的狀態一定滿足）。 -/
theorem merge_assoc {U A B C : State} (hU : WF U) (hA : Sub A U) (hB : Sub B U) (hC : Sub C U) :
    merge (merge A B) C ≈ₛ merge A (merge B C) := by
  unfold merge
  have h1 := absorb_left (X := C) hU (union_sub hA hB)
  have h2 := absorb (X := A) hU (union_sub hB hC)
  exact h1.trans ((norm_congr (union_assoc A B C)).trans h2.symm)

/-- 定理 2 的核心：只要新加的東西 `N` 也在滿足 `WF` 的宇宙裡，`merge S (apply S N) = apply S N`。
（`System.lean` 證明每個本機操作做出的 `N` 都滿足這個前提。） -/
theorem inflation {U S N : State} (hU : WF U) (hS : Sub S U) (hN : Sub N U) :
    merge S (apply S N) ≈ₛ apply S N := by
  unfold merge apply
  have h1 := absorb (X := S) hU (union_sub hS hN)
  have h2 : union S (union S N) ≈ₛ union S N :=
    (union_assoc S S N).symm.trans (union_congr (union_self S) (Same.refl N))
  exact h1.trans (norm_congr h2)

end Onden
