/-
定理 1（合併是 join）與它的關鍵引理 `absorb`：`norm (X ∪ norm Y) = norm (X ∪ Y)`。

`absorb` 需要的前提寫成 `WF U`：所有曾經出現過的寫入（宇宙 `U`）滿足的四條性質。
它們由「狀態只由本機操作與合併產生」保證，證明在 `System.lean`（`Inv` 的 `wf`）。
-/
import Onden.Lemmas

namespace Onden

/-- 宇宙 `U`（每一台曾經做出的每一筆，含沒有值的副本）滿足的性質。 -/
structure WF (U : State) : Prop where
  /-- 看過一筆，就看過那一筆看過的全部（同一欄位、同一代）。 -/
  sawTrans : ∀ x ∈ U.cells, ∀ y ∈ U.cells, x.unit = y.unit → x.gen = y.gen → x.genOther = y.genOther →
    x.dot ∈ y.saw → ∀ d ∈ x.saw, d ∈ y.saw
  /-- 沒有一筆看過自己。 -/
  acyclic : ∀ x ∈ U.cells, x.dot ∉ x.saw
  /-- 永久刪除（這一列的或第二則筆記的）看過一格，就看過那一格看過的、同一欄位的格（`purge` 的 `seen` 收的是頭加上它們的 `saw`）。 -/
  seenClosed : ∀ e ∈ U.lives, ∀ x ∈ U.cells, (x.dot, x.unit) ∈ e.seen →
    ∀ d ∈ x.saw, (d, x.unit) ∈ e.seen
  /-- 按掉一格，就按掉那一格看過的同一欄位的格（已採用的修正）。 -/
  dismissClosed : ∀ e ∈ U.dismissals, ∀ x ∈ U.cells, (x.dot, x.unit) ∈ e.items →
    ∀ d ∈ x.saw, (d, x.unit) ∈ e.items

/-- 被取代的一筆，一路往上一定找得到一個沒被取代的（頭），而且它也看過這一筆；頭若是沒有值的副本、有值的那份也在，
就取有值的那份（兩份的號碼、欄位、代、`saw` 都相同）。 -/
theorem descent {U Y : State} (hU : WF U) (hY : ∀ x ∈ Y.cells, x ∈ U.cells) {c : Cell}
    (hs : superseded Y c) :
    ∃ h ∈ Y.cells, h.unit = c.unit ∧ h.gen = c.gen ∧ h.genOther = c.genOther ∧ c.dot ∈ h.saw ∧
      ¬ superseded Y h ∧ ¬ shadowed Y h := by
  let P : Cell → Prop := fun h => h.unit = c.unit ∧ h.gen = c.gen ∧ h.genOther = c.genOther ∧ c.dot ∈ h.saw
  let M := Y.cells.filter (fun h => decide (P h))
  let f : Cell → Nat := fun z =>
    cnt (fun w => w.unit = c.unit ∧ w.gen = c.gen ∧ w.genOther = c.genOther ∧ w.dot ∈ z.saw) Y.cells
  obtain ⟨c', hc', hP'⟩ := hs
  have hM : M ≠ [] := by
    intro h
    have : c' ∈ M := List.mem_filter.mpr ⟨hc', by simpa [P] using hP'⟩
    rw [h] at this; simp at this
  obtain ⟨h, hhM, hmax⟩ := exists_max f M hM
  have hh := List.mem_filter.mp hhM
  have hPh : P h := by simpa using hh.2
  have hnsh : ¬ superseded Y h := by
    rintro ⟨h2, hh2, hu, hg, ho, hd⟩
    have hsub := hU.sawTrans h (hY h hh.1) h2 (hY h2 hh2) hu.symm hg.symm ho.symm hd
    have hP2 : P h2 := ⟨hu.trans hPh.1, hg.trans hPh.2.1, ho.trans hPh.2.2.1, hsub _ hPh.2.2.2⟩
    have hM2 : h2 ∈ M := List.mem_filter.mpr ⟨hh2, by simpa using hP2⟩
    have hlt : f h < f h2 := by
      apply cnt_lt
      · intro w _ hw; exact ⟨hw.1, hw.2.1, hw.2.2.1, hsub _ hw.2.2.2⟩
      · exact ⟨h, hh.1, ⟨hPh.1, hPh.2.1, hPh.2.2.1, hd⟩, fun hw => hU.acyclic h (hY h hh.1) hw.2.2.2⟩
    have := hmax h2 hM2
    omega
  by_cases hsh : shadowed Y h
  · obtain ⟨_, h', hh', hv, hb⟩ := hsh
    obtain ⟨-, hu, hg, ho, hsaw, -⟩ := bare_keys hb
    refine ⟨h', hh', hu.trans hPh.1, hg.trans hPh.2.1, ho.trans hPh.2.2.1, hsaw ▸ hPh.2.2.2,
      fun hs => hnsh ((superseded_bare hb).mp hs), fun hs => by rw [hs.1] at hv; exact Bool.noConfusion hv⟩
  · exact ⟨h, hh.1, hPh.1, hPh.2.1, hPh.2.2.1, hPh.2.2.2, hnsh, hsh⟩

/-- 結束一個頭 `h` 的紀錄（刪除看過它、或它被按掉），也結束 `h` 看過的、同一欄位同一代的 `c`
（見證收進去時帶著 `h` 看過的：`WF` 的 `seenClosed`、`dismissClosed`）。 -/
theorem ended_down {U Y : State} (hU : WF U) (hY : Sub Y U) {h c : Cell} (hhY : h ∈ Y.cells)
    (hu : h.unit = c.unit) (hg : h.gen = c.gen) (ho : h.genOther = c.genOther) (hdot : c.dot ∈ h.saw)
    (heh : ended Y h) : ended Y c := by
  rcases heh with ⟨hdead, hwhy⟩ | ⟨hdead, hwhy⟩
  · refine Or.inl ⟨by rw [← hg]; exact hdead, ?_⟩
    rcases hwhy with ⟨e, he, hel, hes⟩ | ⟨e, he, hei⟩
    · have := hU.seenClosed e (hY.1 e he) h (hY.2.1 h hhY) hes _ hdot
      rw [hu] at this
      exact Or.inl ⟨e, he, by rw [← hg]; exact hel, this⟩
    · have := hU.dismissClosed e (hY.2.2 e he) h (hY.2.1 h hhY) hei _ hdot
      rw [hu] at this
      exact Or.inr ⟨e, he, this⟩
  · refine Or.inr ⟨by rw [← ho]; exact hdead, ?_⟩
    rcases hwhy with ⟨e, he, hel, hes⟩ | ⟨e, he, hei⟩
    · have := hU.seenClosed e (hY.1 e he) h (hY.2.1 h hhY) hes _ hdot
      rw [hu] at this
      exact Or.inl ⟨e, he, by rw [← ho]; exact hel, this⟩
    · have := hU.dismissClosed e (hY.2.2 e he) h (hY.2.1 h hhY) hei _ hdot
      rw [hu] at this
      exact Or.inr ⟨e, he, this⟩

/-- 關鍵引理：先把 `Y` 正規化再合，和直接合，結果相同。
`Y` 被去掉的格子，它們的見證（頭、刪除的 `seen`、按掉的 `items`、有值的副本）都還在。 -/
theorem absorb {U X Y : State} (hU : WF U) (hY : Sub Y U) :
    norm (union X (norm Y)) ≈ₛ norm (union X Y) := by
  have hl : ∀ e, e ∈ (union X (norm Y)).lives ↔ e ∈ (union X Y).lives := fun _ => Iff.rfl
  have hd : ∀ x, x ∈ (union X (norm Y)).dismissals ↔ x ∈ (union X Y).dismissals := fun _ => Iff.rfl
  refine ⟨fun _ => Iff.rfl, fun c => ?_, fun _ => Iff.rfl⟩
  rw [mem_norm_cells, mem_norm_cells, ended_congr hl hd]
  have hYU : ∀ x ∈ Y.cells, x ∈ U.cells := hY.2.1
  have hXY : ∀ x ∈ (union X (norm Y)).cells, x ∈ (union X Y).cells := by
    intro x hx
    simp only [union_cells, List.mem_append] at hx ⊢
    exact hx.imp id (fun h => (mem_norm_cells.mp h).1)
  have hlY : ∀ e ∈ Y.lives, e ∈ (union X Y).lives := fun e he => List.mem_append_right _ he
  have hdY : ∀ x ∈ Y.dismissals, x ∈ (union X Y).dismissals := fun x hx => List.mem_append_right _ hx
  have hcY : ∀ x ∈ Y.cells, x ∈ (union X Y).cells := fun x hx => List.mem_append_right _ hx
  have hnY : ∀ x ∈ (norm Y).cells, x ∈ (union X (norm Y)).cells := fun x hx => List.mem_append_right _ hx
  -- 結束 `Y` 的頭 `h` 的紀錄，也結束 `h` 看過的 `c`
  have endedDown : ∀ h ∈ Y.cells, h.unit = c.unit → h.gen = c.gen → h.genOther = c.genOther →
      c.dot ∈ h.saw → ended Y h → ended (union X Y) c := fun h hhY hu hg ho hdot heh =>
    ended_mono hlY hdY (ended_down hU hY hhY hu hg ho hdot heh)
  have supOK : ¬ superseded (union X (norm Y)) c → ¬ ended (union X Y) c →
      ¬ superseded (union X Y) c := by
    rintro hns hne ⟨c', hc', hu, hg, ho, hdot⟩
    simp only [union_cells, List.mem_append] at hc'
    rcases hc' with hc' | hc'
    · exact hns ⟨c', by simp [hc'], hu, hg, ho, hdot⟩
    · obtain ⟨h, hhY, hu', hg', ho', hdot', hnsh, hshh⟩ :=
        descent hU hYU (c := c) ⟨c', hc', hu, hg, ho, hdot⟩
      by_cases heh : ended Y h
      · exact hne (endedDown h hhY hu' hg' ho' hdot' heh)
      · exact hns ⟨h, hnY h (mem_norm_cells.mpr ⟨hhY, hnsh, heh, hshh⟩), hu', hg', ho', hdot'⟩
  constructor
  · rintro ⟨hmem, hns, hne, hsh⟩
    have hns' := supOK hns hne
    refine ⟨?_, hns', hne, ?_⟩
    · simp only [union_cells, List.mem_append] at hmem ⊢
      exact hmem.imp id (fun h => (mem_norm_cells.mp h).1)
    · rintro ⟨hv, c', hc', hcv, hb⟩
      simp only [union_cells, List.mem_append] at hc'
      rcases hc' with hc' | hc'
      · exact hsh ⟨hv, c', by simp [hc'], hcv, hb⟩
      · -- 有值的副本 `c'` 在 `Y`：它被正規化留下，或它被取代／結束（那 `c` 也一樣）
        refine hsh ⟨hv, c', hnY c' (mem_norm_cells.mpr ⟨hc', fun hs => ?_, fun he => ?_, fun hs => ?_⟩), hcv, hb⟩
        · exact hns' (superseded_mono hcY ((superseded_bare hb).mp hs))
        · exact hne (ended_mono hlY hdY ((ended_bare hb).mp he))
        · rw [hs.1] at hcv; exact Bool.noConfusion hcv
  · rintro ⟨hmem, hns, hne, hsh⟩
    refine ⟨?_, fun hs => hns (superseded_mono hXY hs), hne, fun hs => hsh (shadowed_mono hXY hs)⟩
    simp only [union_cells, List.mem_append] at hmem ⊢
    rcases hmem with h | h
    · exact Or.inl h
    · refine Or.inr (mem_norm_cells.mpr ⟨h, fun hs => hns (superseded_mono hcY hs),
        fun he => hne (ended_mono hlY hdY he), fun hs => hsh (shadowed_mono hcY hs)⟩)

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
