/-
基本引理：代數的最大值、各個判斷對狀態是單調的、`Same` 是等價關係、`norm` 與 `union` 尊重 `Same`。
-/
import Onden.Model

namespace Onden

/-! ## 代數 -/

theorem le_maxLife {e : LifeEvent} {l : List LifeEvent} (h : e ∈ l) : e.life ≤ maxLife l := by
  induction l with
  | nil => simp at h
  | cons x xs ih =>
    simp only [maxLife]
    rcases List.mem_cons.mp h with rfl | h
    · exact Nat.le_max_left _ _
    · exact Nat.le_trans (ih h) (Nat.le_max_right _ _)

theorem maxLife_le {l : List LifeEvent} {n : Nat} (h : ∀ e ∈ l, e.life ≤ n) : maxLife l ≤ n := by
  induction l with
  | nil => simp [maxLife]
  | cons x xs ih =>
    simp only [maxLife]
    exact Nat.max_le.mpr ⟨h x (List.mem_cons_self ..), ih (fun e he => h e (List.mem_cons_of_mem _ he))⟩

/-- 代數不是 0，就是某一個紀錄的代數。 -/
theorem maxLife_mem (l : List LifeEvent) : maxLife l = 0 ∨ ∃ e ∈ l, e.life = maxLife l := by
  induction l with
  | nil => exact Or.inl rfl
  | cons x xs ih =>
    simp only [maxLife]
    by_cases hx : maxLife xs ≤ x.life
    · exact Or.inr ⟨x, List.mem_cons_self .., (Nat.max_eq_left hx).symm⟩
    · have hm : max x.life (maxLife xs) = maxLife xs := Nat.max_eq_right (by omega)
      rw [hm]
      rcases ih with h0 | ⟨e, he, hl⟩
      · exact Or.inl h0
      · exact Or.inr ⟨e, List.mem_cons_of_mem _ he, hl⟩

theorem life_mono {S T : State} (hl : ∀ e ∈ S.lives, e ∈ T.lives) : life S ≤ life T :=
  maxLife_le (fun _ he => le_maxLife (hl _ he))

theorem le_life {S : State} {e : LifeEvent} (h : e ∈ S.lives) : e.life ≤ life S := le_maxLife h

theorem le_maxLife2 {e : LifeEvent} {l : List LifeEvent} (h : e ∈ l) : e.life2 ≤ maxLife2 l := by
  induction l with
  | nil => simp at h
  | cons x xs ih =>
    simp only [maxLife2]
    rcases List.mem_cons.mp h with rfl | h
    · exact Nat.le_max_left _ _
    · exact Nat.le_trans (ih h) (Nat.le_max_right _ _)

theorem maxLife2_le {l : List LifeEvent} {n : Nat} (h : ∀ e ∈ l, e.life2 ≤ n) : maxLife2 l ≤ n := by
  induction l with
  | nil => simp [maxLife2]
  | cons x xs ih =>
    simp only [maxLife2]
    exact Nat.max_le.mpr ⟨h x (List.mem_cons_self ..), ih (fun e he => h e (List.mem_cons_of_mem _ he))⟩

theorem life2_mono {S T : State} (hl : ∀ e ∈ S.lives, e ∈ T.lives) : life2 S ≤ life2 T :=
  maxLife2_le (fun _ he => le_maxLife2 (hl _ he))

theorem bare_bare (c : Cell) : c.bare.bare = c.bare := rfl

/-- 同一筆寫入的兩份副本（`bare` 相同）：除了值與「有沒有值」，每一欄都相同。 -/
theorem bare_keys {c c' : Cell} (h : c'.bare = c.bare) :
    c'.dot = c.dot ∧ c'.unit = c.unit ∧ c'.gen = c.gen ∧ c'.genOther = c.genOther ∧ c'.saw = c.saw ∧
      c'.deleted = c.deleted ∧ c'.parts = c.parts := by
  have h1 := congrArg Cell.dot h; have h2 := congrArg Cell.unit h; have h3 := congrArg Cell.gen h
  have h4 := congrArg Cell.genOther h; have h5 := congrArg Cell.saw h; have h6 := congrArg Cell.deleted h
  have h7 := congrArg Cell.parts h
  exact ⟨h1, h2, h3, h4, h5, h6, h7⟩

/-! ## 判斷的單調性 -/

theorem inSeen_mono {S T : State} (hl : ∀ e ∈ S.lives, e ∈ T.lives) {g d} :
    inSeen S g d → inSeen T g d := fun ⟨e, he, h1, h2⟩ => ⟨e, hl e he, h1, h2⟩

theorem dead_mono {S T : State} (hl : ∀ e ∈ S.lives, e ∈ T.lives) {g} : dead S g → dead T g :=
  fun h => Nat.le_trans h (life_mono hl)

theorem dismissed_mono {S T : State} (hd : ∀ x ∈ S.dismissals, x ∈ T.dismissals) {p} :
    dismissed S p → dismissed T p := fun ⟨e, he, h⟩ => ⟨e, hd e he, h⟩

theorem inSeen2_mono {S T : State} (hl : ∀ e ∈ S.lives, e ∈ T.lives) {g d} :
    inSeen2 S g d → inSeen2 T g d := fun ⟨e, he, h1, h2⟩ => ⟨e, hl e he, h1, h2⟩

theorem dead2_mono {S T : State} (hl : ∀ e ∈ S.lives, e ∈ T.lives) {g} : dead2 S g → dead2 T g :=
  fun h => ⟨h.1, Nat.le_trans h.2 (life2_mono hl)⟩

theorem deadE_mono {S T : State} (hl : ∀ e ∈ S.lives, e ∈ T.lives) {g o} :
    dead S g ∨ dead2 S o → dead T g ∨ dead2 T o :=
  Or.imp (dead_mono hl) (dead2_mono hl)

theorem ended_mono {S T : State} (hl : ∀ e ∈ S.lives, e ∈ T.lives)
    (hd : ∀ x ∈ S.dismissals, x ∈ T.dismissals) {c} : ended S c → ended T c := by
  rintro (⟨h1, h2⟩ | ⟨h1, h2⟩)
  · exact Or.inl ⟨dead_mono hl h1, h2.imp (inSeen_mono hl) (dismissed_mono hd)⟩
  · exact Or.inr ⟨dead2_mono hl h1, h2.imp (inSeen2_mono hl) (dismissed_mono hd)⟩

theorem superseded_mono {S T : State} (hc : ∀ c ∈ S.cells, c ∈ T.cells) {c} :
    superseded S c → superseded T c := fun ⟨c', hc', h⟩ => ⟨c', hc c' hc', h⟩

theorem shadowed_mono {S T : State} (hc : ∀ c ∈ S.cells, c ∈ T.cells) {c} :
    shadowed S c → shadowed T c := fun ⟨hv, c', hc', h⟩ => ⟨hv, c', hc c' hc', h⟩

/-- `superseded`、`ended` 只看號碼、欄位、代（`gen`、`genOther`）：同一筆寫入的兩份副本一樣。 -/
theorem superseded_bare {S : State} {c c' : Cell} (h : c'.bare = c.bare) :
    superseded S c' ↔ superseded S c := by
  obtain ⟨hd, hu, hg, ho, -⟩ := bare_keys h
  simp only [superseded, hd, hu, hg, ho]

theorem ended_bare {S : State} {c c' : Cell} (h : c'.bare = c.bare) : ended S c' ↔ ended S c := by
  obtain ⟨hd, hu, hg, ho, -⟩ := bare_keys h
  simp only [ended, hd, hu, hg, ho]

/-! ## `Same` -/

theorem Same.refl (S : State) : S ≈ₛ S := ⟨fun _ => Iff.rfl, fun _ => Iff.rfl, fun _ => Iff.rfl⟩
theorem Same.symm {S T : State} (h : S ≈ₛ T) : T ≈ₛ S :=
  ⟨fun e => (h.1 e).symm, fun c => (h.2.1 c).symm, fun x => (h.2.2 x).symm⟩
theorem Same.trans {S T V : State} (h : S ≈ₛ T) (h' : T ≈ₛ V) : S ≈ₛ V :=
  ⟨fun e => (h.1 e).trans (h'.1 e), fun c => (h.2.1 c).trans (h'.2.1 c),
   fun x => (h.2.2 x).trans (h'.2.2 x)⟩

/-- 「元素相同」的可執行檢查（具體情境用 `decide` 算）。 -/
def sameCheck (S T : State) : Bool :=
  S.lives.all (· ∈ T.lives) && T.lives.all (· ∈ S.lives) && S.cells.all (· ∈ T.cells) &&
    T.cells.all (· ∈ S.cells) && S.dismissals.all (· ∈ T.dismissals) && T.dismissals.all (· ∈ S.dismissals)

theorem same_of_check {S T : State} (h : sameCheck S T = true) : S ≈ₛ T := by
  simp only [sameCheck, Bool.and_eq_true, List.all_eq_true, decide_eq_true_eq] at h
  obtain ⟨⟨⟨⟨⟨h1, h2⟩, h3⟩, h4⟩, h5⟩, h6⟩ := h
  exact ⟨fun e => ⟨h1 e, h2 e⟩, fun c => ⟨h3 c, h4 c⟩, fun x => ⟨h5 x, h6 x⟩⟩

theorem Sub.refl (S : State) : Sub S S := ⟨fun _ h => h, fun _ h => h, fun _ h => h⟩
theorem Sub.trans {S T V : State} (h : Sub S T) (h' : Sub T V) : Sub S V :=
  ⟨fun e he => h'.1 e (h.1 e he), fun c hc => h'.2.1 c (h.2.1 c hc),
   fun x hx => h'.2.2 x (h.2.2 x hx)⟩
theorem Same.sub {S T : State} (h : S ≈ₛ T) : Sub S T :=
  ⟨fun e he => (h.1 e).mp he, fun c hc => (h.2.1 c).mp hc, fun x hx => (h.2.2 x).mp hx⟩

theorem life_congr {S T : State} (h : S ≈ₛ T) : life S = life T :=
  Nat.le_antisymm (life_mono (fun e he => (h.1 e).mp he)) (life_mono (fun e he => (h.1 e).mpr he))

theorem life2_congr {S T : State} (h : S ≈ₛ T) : life2 S = life2 T :=
  Nat.le_antisymm (life2_mono (fun e he => (h.1 e).mp he)) (life2_mono (fun e he => (h.1 e).mpr he))

theorem superseded_congr {S T : State} (h : ∀ c, c ∈ S.cells ↔ c ∈ T.cells) {c} :
    superseded S c ↔ superseded T c :=
  ⟨superseded_mono (fun c hc => (h c).mp hc), superseded_mono (fun c hc => (h c).mpr hc)⟩

/-- `ended` 只看 `lives` 與 `dismissals`。 -/
theorem ended_congr {S T : State} (hl : ∀ e, e ∈ S.lives ↔ e ∈ T.lives)
    (hd : ∀ x, x ∈ S.dismissals ↔ x ∈ T.dismissals) {c} : ended S c ↔ ended T c :=
  ⟨ended_mono (fun e he => (hl e).mp he) (fun x hx => (hd x).mp hx),
   ended_mono (fun e he => (hl e).mpr he) (fun x hx => (hd x).mpr hx)⟩

/-! ## `norm` 與 `union` -/

theorem mem_norm_cells {S : State} {c : Cell} :
    c ∈ (norm S).cells ↔ c ∈ S.cells ∧ ¬ superseded S c ∧ ¬ ended S c ∧ ¬ shadowed S c := by
  simp only [norm, keep, List.mem_filter, decide_eq_true_eq]

@[simp] theorem norm_lives (S : State) : (norm S).lives = S.lives := rfl
@[simp] theorem norm_dismissals (S : State) : (norm S).dismissals = S.dismissals := rfl
@[simp] theorem union_lives (S T : State) : (union S T).lives = S.lives ++ T.lives := rfl
@[simp] theorem union_cells (S T : State) : (union S T).cells = S.cells ++ T.cells := rfl
@[simp] theorem union_dismissals (S T : State) :
    (union S T).dismissals = S.dismissals ++ T.dismissals := rfl

theorem life_norm (S : State) : life (norm S) = life S := rfl
theorem life2_norm (S : State) : life2 (norm S) = life2 S := rfl

theorem norm_sub (S : State) : Sub (norm S) S :=
  ⟨fun _ h => h, fun _ h => (mem_norm_cells.mp h).1, fun _ h => h⟩

theorem shadowed_congr {S T : State} (h : ∀ c, c ∈ S.cells ↔ c ∈ T.cells) {c} :
    shadowed S c ↔ shadowed T c :=
  ⟨shadowed_mono (fun c hc => (h c).mp hc), shadowed_mono (fun c hc => (h c).mpr hc)⟩

theorem norm_congr {S T : State} (h : S ≈ₛ T) : norm S ≈ₛ norm T := by
  refine ⟨h.1, fun c => ?_, h.2.2⟩
  rw [mem_norm_cells, mem_norm_cells, h.2.1 c, superseded_congr h.2.1, ended_congr h.1 h.2.2,
    shadowed_congr h.2.1]

theorem union_congr {S S' T T' : State} (h : S ≈ₛ S') (h' : T ≈ₛ T') : union S T ≈ₛ union S' T' := by
  refine ⟨fun e => ?_, fun c => ?_, fun x => ?_⟩ <;>
    simp only [union_lives, union_cells, union_dismissals, List.mem_append]
  · rw [h.1 e, h'.1 e]
  · rw [h.2.1 c, h'.2.1 c]
  · rw [h.2.2 x, h'.2.2 x]

theorem union_comm (S T : State) : union S T ≈ₛ union T S := by
  refine ⟨fun e => ?_, fun c => ?_, fun x => ?_⟩ <;>
    simp only [union_lives, union_cells, union_dismissals, List.mem_append, Or.comm]

theorem union_assoc (S T V : State) : union (union S T) V ≈ₛ union S (union T V) := by
  refine ⟨fun e => ?_, fun c => ?_, fun x => ?_⟩ <;>
    simp only [union_lives, union_cells, union_dismissals, List.mem_append, or_assoc]

theorem union_self (S : State) : union S S ≈ₛ S := by
  refine ⟨fun e => ?_, fun c => ?_, fun x => ?_⟩ <;>
    simp only [union_lives, union_cells, union_dismissals, List.mem_append, or_self]

theorem sub_union_left (S T : State) : Sub S (union S T) :=
  ⟨fun _ h => List.mem_append_left _ h, fun _ h => List.mem_append_left _ h,
   fun _ h => List.mem_append_left _ h⟩
theorem sub_union_right (S T : State) : Sub T (union S T) :=
  ⟨fun _ h => List.mem_append_right _ h, fun _ h => List.mem_append_right _ h,
   fun _ h => List.mem_append_right _ h⟩
theorem union_sub {S T V : State} (h : Sub S V) (h' : Sub T V) : Sub (union S T) V := by
  refine ⟨fun e he => ?_, fun c hc => ?_, fun x hx => ?_⟩ <;>
    simp only [union_lives, union_cells, union_dismissals, List.mem_append] at * <;>
    first
    | (rcases he with he | he; exact h.1 e he; exact h'.1 e he)
    | (rcases hc with hc | hc; exact h.2.1 c hc; exact h'.2.1 c hc)
    | (rcases hx with hx | hx; exact h.2.2 x hx; exact h'.2.2 x hx)

/-! ## 有限串列上的最大者（給「一路往上找到頭」用） -/

/-- 非空串列上，`f` 取最大值的元素存在。 -/
theorem exists_max {α} (f : α → Nat) : ∀ (l : List α), l ≠ [] → ∃ x ∈ l, ∀ y ∈ l, f y ≤ f x
  | [], h => absurd rfl h
  | [a], _ => ⟨a, List.mem_singleton_self a, fun y hy => by rw [List.mem_singleton.mp hy]; exact Nat.le_refl _⟩
  | a :: b :: l, _ => by
    obtain ⟨x, hx, hmax⟩ := exists_max f (b :: l) (List.cons_ne_nil _ _)
    by_cases hax : f x ≤ f a
    · refine ⟨a, List.mem_cons_self .., fun y hy => ?_⟩
      rcases List.mem_cons.mp hy with rfl | hy
      · exact Nat.le_refl _
      · exact Nat.le_trans (hmax y hy) hax
    · refine ⟨x, List.mem_cons_of_mem _ hx, fun y hy => ?_⟩
      rcases List.mem_cons.mp hy with rfl | hy
      · omega
      · exact hmax y hy

/-- 自己寫的計數（不依賴標準庫 `countP` 的引理名稱）。 -/
def cnt {α} (p : α → Prop) [DecidablePred p] : List α → Nat
  | [] => 0
  | a :: l => (if p a then 1 else 0) + cnt p l

theorem cnt_lt {α} (p q : α → Prop) [DecidablePred p] [DecidablePred q] :
    ∀ (l : List α), (∀ x ∈ l, p x → q x) → (∃ x ∈ l, q x ∧ ¬ p x) → cnt p l < cnt q l
  | [], _, ⟨_, hx, _⟩ => by simp at hx
  | a :: l, himp, ⟨x, hx, hq, hp⟩ => by
    have himp' : ∀ y ∈ l, p y → q y := fun y hy => himp y (List.mem_cons_of_mem _ hy)
    have hle : cnt p l ≤ cnt q l := cnt_le p q l himp'
    simp only [cnt]
    rcases List.mem_cons.mp hx with rfl | hx
    · simp [hq, hp]; omega
    · have := cnt_lt p q l himp' ⟨x, hx, hq, hp⟩
      by_cases hpa : p a
      · simp [hpa, himp a (List.mem_cons_self ..) hpa]; omega
      · by_cases hqa : q a <;> simp [hpa, hqa] <;> omega
where
  cnt_le (p q : α → Prop) [DecidablePred p] [DecidablePred q] :
      ∀ (l : List α), (∀ x ∈ l, p x → q x) → cnt p l ≤ cnt q l
    | [], _ => Nat.le_refl _
    | a :: l, himp => by
      have := cnt_le p q l (fun y hy => himp y (List.mem_cons_of_mem _ hy))
      simp only [cnt]
      by_cases hpa : p a
      · simp [hpa, himp a (List.mem_cons_self ..) hpa]; omega
      · by_cases hqa : q a <;> simp [hpa, hqa] <;> omega

end Onden
