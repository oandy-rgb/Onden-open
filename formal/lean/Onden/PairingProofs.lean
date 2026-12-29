import Onden.ParagraphPairing
import Onden.ParagraphProofs

/-!
配對守得住前提（`Given`），不管像不像怎麼判斷；所以組合那幾條對任何一次猜測都成立。
-/
namespace Onden.ParagraphMerge

/-! ## 「鬆的」小段不相鄰

插入，或寫的段數比換掉的多的那種小段，是之後兩步會再切開、切出插入的。它們不相鄰，切出來的插入就不會撞在同一個位置。 -/

def Loose (p : Piece) : Prop := p.len = 0 ∨ p.len < p.now.length

def Apart : List Piece → Prop
  | p :: q :: rest => ¬(Loose p ∧ Loose q) ∧ Apart (q :: rest)
  | _ => True

/-- 沒有兩筆插入相鄰。 -/
def NoPair : List Piece → Prop
  | p :: q :: rest => ¬(p.len = 0 ∧ q.len = 0) ∧ NoPair (q :: rest)
  | _ => True

theorem apart_cons_tight {a : Piece} {r : List Piece} (ha : ¬Loose a) (h : Apart r) : Apart (a :: r) := by
  cases r with
  | nil => trivial
  | cons q r => exact ⟨fun c => ha c.1, h⟩

theorem apart_append_tight {a : Piece} {r : List Piece} (ha : ¬Loose a) (hr : Apart (a :: r)) :
    ∀ xs : List Piece, Apart xs → Apart (xs ++ a :: r) := by
  intro xs
  induction xs with
  | nil => intro _; exact hr
  | cons x xs ih =>
    intro h
    cases xs with
    | nil => exact ⟨fun c => ha c.2, hr⟩
    | cons y ys => exact ⟨h.1, ih h.2⟩

theorem noPair_append_tight {a : Piece} {r : List Piece} (ha : a.len ≠ 0) (hr : NoPair (a :: r)) :
    ∀ xs : List Piece, NoPair xs → NoPair (xs ++ a :: r) := by
  intro xs
  induction xs with
  | nil => intro _; exact hr
  | cons x xs ih =>
    intro h
    cases xs with
    | nil => exact ⟨fun c => ha c.2, hr⟩
    | cons y ys => exact ⟨h.1, ih h.2⟩

theorem noPair_cons_tight {a : Piece} {r : List Piece} (ha : a.len ≠ 0) (h : NoPair r) : NoPair (a :: r) := by
  cases r with
  | nil => trivial
  | cons q r => exact ⟨fun c => ha c.1, h⟩

/-! ## 配對（`lineUp`） -/

theorem covers_each : ∀ (n frm : Nat) (now : List Para), Covers frm (frm + n) (each frm n now) := by
  intro n
  induction n with
  | zero => intro frm now; simp [each, Covers]
  | succ n ih =>
    intro frm now
    refine ⟨rfl, ?_⟩
    have := ih (frm + 1) (now.drop 1)
    rwa [Nat.add_assoc, Nat.add_comm 1 n] at this

theorem paragraphs_each : ∀ (n frm : Nat) (now : List Para), paragraphs (each frm n now) = now.take n := by
  intro n
  induction n with
  | zero => intro frm now; simp [each, paragraphs]
  | succ n ih =>
    intro frm now
    have h := ih (frm + 1) (now.drop 1)
    simp only [each, paragraphs, List.flatMap_cons] at h ⊢
    rw [h, Nat.add_comm n 1, List.take_add]

theorem tight_each : ∀ (n frm : Nat) (now : List Para), ∀ p ∈ each frm n now, ¬Loose p := by
  intro n
  induction n with
  | zero => intro frm now p h; cases h
  | succ n ih =>
    intro frm now p h
    rcases List.mem_cons.mp h with rfl | h
    · simp only [Loose, List.length_take]; omega
    · exact ih _ _ p h

theorem apart_of_tight : ∀ xs : List Piece, (∀ p ∈ xs, ¬Loose p) → Apart xs := by
  intro xs
  induction xs with
  | nil => intro _; trivial
  | cons x xs ih =>
    intro h
    exact apart_cons_tight (h x (by simp)) (ih fun p hp => h p (List.mem_cons_of_mem _ hp))

theorem flush_spec (same : Bool) (frm len : Nat) (now : List Para) :
    Covers frm (frm + len) (flush same frm len now) ∧ paragraphs (flush same frm len now) = now ∧ Apart (flush same frm len now) := by
  unfold flush
  split
  · rename_i h
    refine ⟨covers_each _ _ _, ?_, apart_of_tight _ (tight_each _ _ _)⟩
    rw [paragraphs_each]
    rcases h with ⟨h, _⟩ | h
    · rw [h, List.take_length]
    · simp [h]
  · exact ⟨⟨rfl, by simp [Covers]⟩, by simp [paragraphs], trivial⟩

/-- **配對**：不管分數怎麼挑錨點，`lineUp` 交出的小段剛好切開這一塊、寫的字一段不多不少，鬆的不相鄰。 -/
theorem lineUp_keeps (pick : Nat → Nat → Option (Nat × Nat)) (kinds : Nat → Nat → Bool) (frm len : Nat) (now : List Para) :
    ∀ (fuel i j gi gj : Nat), gi ≤ i → gj ≤ j → gi ≤ len →
      Covers (frm + gi) (frm + len) (lineUpLoop pick kinds frm len now fuel i j gi gj)
      ∧ paragraphs (lineUpLoop pick kinds frm len now fuel i j gi gj) = now.drop gj
      ∧ Apart (lineUpLoop pick kinds frm len now fuel i j gi gj) := by
  intro fuel
  have done : ∀ gi gj : Nat, gi ≤ len →
      Covers (frm + gi) (frm + len) (flush (kinds gi gj) (frm + gi) (len - gi) (now.drop gj))
      ∧ paragraphs (flush (kinds gi gj) (frm + gi) (len - gi) (now.drop gj)) = now.drop gj
      ∧ Apart (flush (kinds gi gj) (frm + gi) (len - gi) (now.drop gj)) := by
    intro gi gj h
    have := flush_spec (kinds gi gj) (frm + gi) (len - gi) (now.drop gj)
    have e : frm + gi + (len - gi) = frm + len := by omega
    rwa [e] at this
  induction fuel with
  | zero => intro i j gi gj _ _ h; exact done gi gj h
  | succ fuel ih =>
    intro i j gi gj hi hj hlen
    unfold lineUpLoop
    split
    · split
      · exact ih _ _ gi gj (by omega) (by omega) hlen
      · rename_i di dj _
        split
        · rename_i h
          have f := flush_spec (kinds gi gj) (frm + gi) (i + di - gi) ((now.drop gj).take (j + dj - gj))
          have e : frm + gi + (i + di - gi) = frm + (i + di) := by omega
          rw [e] at f
          have r := ih (i + di + 1) (j + dj + 1) (i + di + 1) (j + dj + 1) (Nat.le_refl _) (Nat.le_refl _) (by omega)
          have tight : ¬Loose ⟨frm + (i + di), 1, (now.drop (j + dj)).take 1⟩ := by
            simp only [Loose, List.length_take]; omega
          refine ⟨covers_append f.1 ⟨rfl, ?_⟩, ?_, apart_append_tight tight (apart_cons_tight tight r.2.2) _ f.2.2⟩
          · have e2 : frm + (i + di) + 1 = frm + (i + di + 1) := by omega
            rw [e2]; exact r.1
          · rw [paragraphs_append, f.2.1]
            have hr := r.2.1
            simp only [paragraphs, List.flatMap_cons] at hr ⊢
            rw [hr]
            have a : now.drop (j + dj + 1) = (now.drop (j + dj)).drop 1 := by rw [List.drop_drop]
            have b : now.drop (j + dj) = (now.drop gj).drop (j + dj - gj) := by
              rw [List.drop_drop]; congr 1; omega
            rw [a, List.take_append_drop, b, List.take_append_drop]
        · exact ih _ _ gi gj (by omega) (by omega) hlen
    · exact done gi gj hlen

theorem piecesOf_keeps (g : Guess) (s : Stretch) (h : s.frm ≤ s.to) :
    Covers s.frm s.to (piecesOf g s) ∧ paragraphs (piecesOf g s) = s.now ∧ Apart (piecesOf g s) := by
  have e : s.frm + (s.to - s.frm) = s.to := by omega
  unfold piecesOf
  split
  · exact ⟨⟨rfl, by simpa [Covers] using e⟩, by simp [paragraphs], trivial⟩
  · have := lineUp_keeps (g.pick s.frm) (g.kinds s.frm) s.frm (s.to - s.frm) s.now (s.to - s.frm + s.now.length) 0 0 0 0
      (Nat.le_refl _) (Nat.le_refl _) (Nat.zero_le _)
    simpa [e] using this

/-! ## 從旁邊切開（`cutAtShared`） -/

theorem cutOff_keeps (head tail : Nat) (p : Piece) :
    Covers p.frm (p.frm + p.len) (cutOff head tail p) ∧ paragraphs (cutOff head tail p) = p.now
    ∧ Apart (cutOff head tail p) ∧ (¬Loose p → cutOff head tail p = [p]) := by
  have self : Covers p.frm (p.frm + p.len) [p] ∧ paragraphs [p] = p.now ∧ Apart [p] :=
    ⟨⟨rfl, by simp [Covers]⟩, by simp [paragraphs], trivial⟩
  unfold cutOff
  split
  · exact ⟨self.1, self.2.1, self.2.2, fun _ => rfl⟩
  · rename_i hg
    have loose : Loose p := by unfold Loose; omega
    split
    · rename_i hsum
      refine ⟨?_, ?_, ?_, fun t => absurd loose t⟩
      · exact covers_filter_nonEmpty ⟨rfl, by simp [Covers]⟩
      · rw [paragraphs_filter_nonEmpty]
        simp only [paragraphs, List.flatMap_cons, List.flatMap_nil, List.append_nil]
        have d : p.now.drop (head + p.len) = (p.now.drop head).drop p.len := by rw [List.drop_drop]
        rw [d, List.take_append_drop, List.take_append_drop]
      · have mid : nonEmpty ⟨p.frm, p.len, (p.now.drop head).take p.len⟩ = true := by
          have : p.len ≠ 0 := by omega
          simp [nonEmpty, this]
        have tight : ¬Loose ⟨p.frm, p.len, (p.now.drop head).take p.len⟩ := by
          simp only [Loose, List.length_take]; omega
        simp only [List.filter_cons, mid, List.filter_nil, if_true]
        split <;> split <;> simp [Apart, tight]
    · exact ⟨self.1, self.2.1, self.2.2, fun _ => rfl⟩

/-- 鬆的不相鄰的一串，逐個換成 `f` 切出來的：鬆的旁邊都是緊的，緊的原樣不動。 -/
theorem flatMap_between {R : List Piece → Prop} (f : Piece → List Piece) (tightKept : ∀ p, ¬Loose p → f p = [p])
    (looseOk : ∀ p, Loose p → R (f p)) (cons : ∀ a r, ¬Loose a → R r → R (a :: r))
    (append : ∀ a r, ¬Loose a → R (a :: r) → ∀ xs, R xs → R (xs ++ a :: r)) (nil : R []) :
    ∀ ps : List Piece, Apart ps → R (ps.flatMap f) := by
  intro ps
  induction ps with
  | nil => intro _; simpa using nil
  | cons p ps ih =>
    intro h
    have rest : Apart ps := by
      cases ps with
      | nil => trivial
      | cons q qs => exact h.2
    rw [List.flatMap_cons]
    by_cases hp : Loose p
    · cases ps with
      | nil => simpa using looseOk p hp
      | cons q qs =>
        have hq : ¬Loose q := fun c => h.1 ⟨hp, c⟩
        have r := ih rest
        rw [List.flatMap_cons, tightKept q hq] at r ⊢
        exact append q _ hq r _ (looseOk p hp)
    · rw [tightKept p hp]
      exact cons p _ hp (ih rest)

theorem covers_flatMap (f : Piece → List Piece) (hf : ∀ p, Covers p.frm (p.frm + p.len) (f p) ∧ paragraphs (f p) = p.now) :
    ∀ (ps : List Piece) (a b : Nat), Covers a b ps → Covers a b (ps.flatMap f) ∧ paragraphs (ps.flatMap f) = paragraphs ps := by
  intro ps
  induction ps with
  | nil => intro a b h; exact ⟨by simpa using h, by simp⟩
  | cons p ps ih =>
    intro a b h
    obtain ⟨hp, hrest⟩ := h
    subst hp
    have r := ih _ _ hrest
    rw [List.flatMap_cons]
    refine ⟨covers_append (hf p).1 r.1, ?_⟩
    rw [paragraphs_append, (hf p).2, r.2]
    simp [paragraphs]

theorem addedOnce_apart : ∀ ps : List Piece, Apart ps → addedOnce ps = ps := by
  intro ps
  induction ps with
  | nil => intro _; rfl
  | cons p ps ih =>
    intro h
    cases ps with
    | nil => rfl
    | cons q qs =>
      have r := ih h.2
      have no : ¬(p.len = 0 ∧ q.len = 0 ∧ p.frm = q.frm) := fun c => h.1 ⟨Or.inl c.1, Or.inl c.2.1⟩
      show (match addedOnce (q :: qs) with
        | x :: rest => if p.len = 0 ∧ x.len = 0 ∧ p.frm = x.frm then ⟨p.frm, 0, p.now ++ x.now⟩ :: rest else p :: x :: rest
        | [] => [p]) = p :: q :: qs
      rw [r]
      simp only [if_neg no]

theorem linedPiece_keeps (others : List Side) (w : Writer) (s : Stretch) (h : s.frm ≤ s.to) :
    Covers s.frm s.to (linedPiece others w s) ∧ paragraphs (linedPiece others w s) = s.now ∧ Apart (linedPiece others w s) := by
  have a := piecesOf_keeps w.guess s h
  have c := covers_flatMap (cutAtShared others) (fun p => ⟨(cutOff_keeps _ _ p).1, (cutOff_keeps _ _ p).2.1⟩) _ _ _ a.1
  have ap : Apart ((piecesOf w.guess s).flatMap (cutAtShared others)) :=
    flatMap_between (cutAtShared others) (fun p => (cutOff_keeps _ _ p).2.2.2) (fun p _ => (cutOff_keeps _ _ p).2.2.1)
      (fun _ _ => apart_cons_tight) (fun _ _ ha hr xs hx => apart_append_tight ha hr xs hx) trivial _ a.2.2
  unfold linedPiece
  rw [addedOnce_apart _ ap]
  exact ⟨c.1, c.2.trans a.2.1, ap⟩

/-! ## 同一個位置只有一筆插入 -/

/-- 插在第 `i` 段前面的有幾筆。 -/
def insertsAt (i : Nat) (ps : List Piece) : Nat := (ps.filter fun p => p.len == 0 && p.frm == i).length

theorem insertsAt_cons (i : Nat) (p : Piece) (ps : List Piece) :
    insertsAt i (p :: ps) = (if p.len = 0 ∧ p.frm = i then 1 else 0) + insertsAt i ps := by
  unfold insertsAt
  rw [List.filter_cons]
  by_cases h : p.len = 0 ∧ p.frm = i
  · simp [h.1, h.2, Nat.add_comm]
  · have : (p.len == 0 && p.frm == i) = false := by
      cases e : (p.len == 0 && p.frm == i)
      · rfl
      · simp only [Bool.and_eq_true, beq_iff_eq] at e; exact absurd e h
    simp [this, h]

theorem insertsAt_append (i : Nat) (xs ys : List Piece) : insertsAt i (xs ++ ys) = insertsAt i xs + insertsAt i ys := by
  simp [insertsAt]

theorem insertsAt_zero (i : Nat) (ps : List Piece) (h : ∀ p ∈ ps, p.len = 0 → p.frm ≠ i) : insertsAt i ps = 0 := by
  unfold insertsAt
  rw [List.length_eq_zero_iff, List.filter_eq_nil_iff]
  intro p hp c
  simp only [Bool.and_eq_true, beq_iff_eq] at c
  exact h p hp c.1 c.2

theorem covers_bounds : ∀ {ps : List Piece} {a b : Nat}, Covers a b ps → a ≤ b ∧ ∀ p ∈ ps, a ≤ p.frm ∧ p.frm + p.len ≤ b := by
  intro ps
  induction ps with
  | nil => intro a b h; simp only [Covers] at h; exact ⟨by omega, fun p hp => by cases hp⟩
  | cons q qs ih =>
    intro a b h
    obtain ⟨hq, hrest⟩ := h
    have r := ih hrest
    refine ⟨by omega, fun p hp => ?_⟩
    rcases List.mem_cons.mp hp with rfl | hp
    · omega
    · have := r.2 p hp; omega

/-- 剛好切開、沒有兩筆插入相鄰 ⇒ 每個位置最多一筆。 -/
theorem one_of_noPair : ∀ (ps : List Piece) (a b : Nat), Covers a b ps → NoPair ps → ∀ i, insertsAt i ps ≤ 1 := by
  intro ps
  induction ps with
  | nil => intro a b _ _ i; simp [insertsAt]
  | cons p ps ih =>
    intro a b h np i
    have rest : NoPair ps := by
      cases ps with
      | nil => trivial
      | cons q qs => exact np.2
    have r := ih _ _ h.2 rest i
    rw [insertsAt_cons]
    split
    · rename_i hp
      have : insertsAt i ps = 0 := by
        cases ps with
        | nil => rfl
        | cons q qs =>
          have hq : q.len ≠ 0 := fun c => np.1 ⟨hp.1, c⟩
          have c : q.frm = a + p.len ∧ Covers (a + p.len + q.len) b qs := h.2
          have b' := covers_bounds c.2
          have hfrm := h.1
          refine insertsAt_zero _ _ fun x hx _ => ?_
          rcases List.mem_cons.mp hx with rfl | hx
          · exact fun _ => hq (by assumption)
          · have := (b'.2 x hx).1
            omega
      omega
    · omega

/-- 反過來：剛好切開、每個位置最多一筆 ⇒ 沒有兩筆相鄰。 -/
theorem noPair_of_one : ∀ (ps : List Piece) (a b : Nat), Covers a b ps → (∀ i, insertsAt i ps ≤ 1) → NoPair ps := by
  intro ps
  induction ps with
  | nil => intro a b _ _; trivial
  | cons p ps ih =>
    intro a b h one
    have r : NoPair ps := ih _ _ h.2 fun i => by
      have := one i; rw [insertsAt_cons] at this; omega
    cases ps with
    | nil => trivial
    | cons q qs =>
      refine ⟨fun c => ?_, r⟩
      have hq : q.frm = a + p.len := h.2.1
      have hp : p.frm = a := h.1
      have same : q.frm = p.frm := by omega
      have := one p.frm
      rw [insertsAt_cons, insertsAt_cons, if_pos ⟨c.1, rfl⟩, if_pos ⟨c.2, same⟩] at this
      omega

theorem insertsAt_filter_le (i : Nat) (f : Piece → Bool) (ps : List Piece) : insertsAt i (ps.filter f) ≤ insertsAt i ps :=
  (List.Sublist.filter _ List.filter_sublist).length_le

/-- 另一邊在 `[frm, frm+len)` 裡起頭的小段：每個位置的插入不比它原來多，而且不在第一個位置、也不在最後面。 -/
theorem insertsAt_theirs (other : Side) (frm len i : Nat) :
    insertsAt i (theirsAt other frm len) ≤ (if frm < i ∧ i < frm + len then insertsAt i other else 0) := by
  have one : ∀ (l : List Nat), l.Nodup →
      insertsAt i (l.flatMap fun k => other.filter fun p => p.frm == k && (k != frm || p.len != 0))
        ≤ if i ∈ l ∧ i ≠ frm then insertsAt i other else 0 := by
    intro l
    induction l with
    | nil => intro _; simp [insertsAt]
    | cons k l ih =>
      intro nd
      obtain ⟨hk, nd⟩ := List.nodup_cons.mp nd
      have r := ih nd
      rw [List.flatMap_cons, insertsAt_append]
      by_cases e : i = k
      · subst e
        have rest : insertsAt i (l.flatMap fun k => other.filter fun p => p.frm == k && (k != frm || p.len != 0)) = 0 := by
          rw [if_neg (fun c => hk c.1)] at r; omega
        rw [rest]
        by_cases f : i = frm
        · have : insertsAt i (other.filter fun p => p.frm == i && (i != frm || p.len != 0)) = 0 := by
            refine insertsAt_zero _ _ fun p hp hl _ => ?_
            have := (List.mem_filter.mp hp).2
            simp [f, hl] at this
          omega
        · rw [if_pos ⟨by simp, f⟩]
          exact insertsAt_filter_le _ _ _
      · have here : insertsAt i (other.filter fun p => p.frm == k && (k != frm || p.len != 0)) = 0 := by
          refine insertsAt_zero _ _ fun p hp _ hi => ?_
          have := (List.mem_filter.mp hp).2
          simp only [Bool.and_eq_true, beq_iff_eq] at this
          exact e (hi.symm.trans this.1)
        rw [here, Nat.zero_add]
        refine Nat.le_trans r ?_
        have : (i ∈ k :: l ∧ i ≠ frm) ↔ (i ∈ l ∧ i ≠ frm) := by simp [e]
        simp only [this, Nat.le_refl]
  have := one (List.range' frm len) List.nodup_range'
  unfold theirsAt
  refine Nat.le_trans this ?_
  have : (i ∈ List.range' frm len ∧ i ≠ frm) ↔ (frm < i ∧ i < frm + len) := by
    rw [List.mem_range'_1]; omega
  simp only [this, Nat.le_refl]

theorem insertsAt_cutLike (i : Nat) : ∀ (ts : List Piece) (l : List Para), insertsAt i (cutLike l ts) = insertsAt i ts := by
  intro ts
  induction ts with
  | nil => intro l; rfl
  | cons t ts ih =>
    intro l
    simp only [cutLike, insertsAt_cons, ih]

/-- `cutAsHeld` 切出來的沒有兩筆插入相鄰，只要別邊每個位置本來就只有一筆。 -/
theorem cutAsHeld_noPair (others : List Side) (one : ∀ o ∈ others, ∀ i, insertsAt i o ≤ 1) (p : Piece) :
    NoPair (cutAsHeld others p) ∧ (¬Loose p → cutAsHeld others p = [p]) := by
  unfold cutAsHeld
  split
  · exact ⟨trivial, fun _ => rfl⟩
  · rename_i hg
    have loose : Loose p := by unfold Loose; omega
    refine ⟨?_, fun t => absurd loose t⟩
    cases h : (others.findSome? fun other =>
        if coversB p.frm (p.frm + p.len) (theirsAt other p.frm p.len)
        then cutBy p (theirsAt other p.frm p.len) else none) with
    | none => exact trivial
    | some r =>
      simp only [Option.getD_some]
      obtain ⟨other, hm, ho⟩ := List.exists_of_findSome?_eq_some h
      split at ho
      · rename_i hc
        have covers := (cutBy_spec ho (covers_of_coversB hc)).1
        refine noPair_of_one _ _ _ covers fun i => ?_
        unfold cutBy at ho
        simp only at ho
        split at ho
        · cases ho
        · cases hk : findRun (paragraphs (theirsAt other p.frm p.len)) p.now with
          | none => rw [hk] at ho; cases ho
          | some k =>
            rw [hk] at ho
            simp only [Option.map_some, Option.some.injEq] at ho
            subst ho
            refine Nat.le_trans (insertsAt_filter_le _ _ _) ?_
            rw [List.cons_append, insertsAt_cons, insertsAt_append, insertsAt_cutLike, insertsAt_cons]
            have mid := insertsAt_theirs other p.frm p.len i
            have o := one other hm i
            have : insertsAt i ([] : List Piece) = 0 := rfl
            rw [this]
            simp only [true_and]
            split at mid <;> split <;> split <;> omega
      · cases ho

theorem insertsAt_group (i : Nat) : ∀ (rest : List (Piece × Nat)) (cur : Piece) (n : Nat),
    insertsAt i (group cur n rest) ≤ insertsAt i (cur :: rest.map Prod.fst) := by
  intro rest
  induction rest with
  | nil => intro cur n; cases n <;> exact Nat.le_refl _
  | cons q rest ih =>
    obtain ⟨q, m⟩ := q
    intro cur n
    cases n with
    | zero =>
      have := ih q m
      simp only [group, List.map_cons]
      rw [insertsAt_cons i cur, insertsAt_cons i cur]
      omega
    | succ n =>
      refine Nat.le_trans (ih (glue cur q) (max n m)) ?_
      simp only [List.map_cons]
      rw [insertsAt_cons, insertsAt_cons i cur, insertsAt_cons i q]
      have : (if (glue cur q).len = 0 ∧ (glue cur q).frm = i then 1 else 0)
          ≤ (if cur.len = 0 ∧ cur.frm = i then 1 else 0) := by
        simp only [glue]
        split <;> split <;> omega
      omega

theorem insertsAt_groupAll (i : Nat) (ps : List (Piece × Nat)) : insertsAt i (groupAll ps) ≤ insertsAt i (ps.map Prod.fst) := by
  cases ps with
  | nil => exact Nat.le_refl _
  | cons p rest => exact insertsAt_group i rest p.1 p.2

theorem map_fst_mapIdx (ps : List Piece) (f : Nat → Nat) : (ps.mapIdx fun n p => (p, f n)).map Prod.fst = ps := by
  apply List.ext_getElem?
  intro n
  simp [List.getElem?_map, List.getElem?_mapIdx, Option.map_map, Function.comp_def]

/-- 一塊走完重切和黏合：仍剛好切開、字不多不少、每個位置最多一筆插入。 -/
theorem cutStretch_keeps (others : List Side) (one : ∀ o ∈ others, ∀ i, insertsAt i o ≤ 1) (w : Writer) (frm : Nat)
    (ps : List Piece) (a b : Nat) (h : Covers a b ps) (ap : Apart ps) :
    Covers a b (cutStretch others w frm ps) ∧ paragraphs (cutStretch others w frm ps) = paragraphs ps
    ∧ ∀ i, insertsAt i (cutStretch others w frm ps) ≤ 1 := by
  have c := cutPieces_covers others ps a b h
  have np : NoPair (ps.flatMap (cutAsHeld others)) := by
    have tight : ∀ x : Piece, ¬Loose x → x.len ≠ 0 := fun x hx c => hx (Or.inl c)
    exact flatMap_between (cutAsHeld others) (fun p => (cutAsHeld_noPair others one p).2)
      (fun p _ => (cutAsHeld_noPair others one p).1) (fun a _ ha => noPair_cons_tight (tight a ha))
      (fun a _ ha hr xs hx => noPair_append_tight (tight a ha) hr xs hx) trivial _ ap
  have o := one_of_noPair _ _ _ c.1 np
  have e := map_fst_mapIdx (ps.flatMap (cutAsHeld others)) (w.guess.glue frm)
  have g := groupAll_covers ((ps.flatMap (cutAsHeld others)).mapIdx fun n p => (p, w.guess.glue frm n)) a b (by rw [e]; exact c.1)
  refine ⟨g.1, ?_, fun i => ?_⟩
  · unfold cutStretch
    rw [g.2, e, c.2]
  · refine Nat.le_trans (insertsAt_groupAll _ _) ?_
    rw [e]; exact o i

/-! ## 整邊 -/

/-- 幾塊照順序排，之間至少隔一段沒改的。 -/
def Sep (n : Nat) : Nat → List Stretch → Prop
  | _, [] => True
  | lo, s :: rest => lo ≤ s.frm ∧ s.frm ≤ s.to ∧ s.to ≤ n ∧ Sep n (s.to + 1) rest

theorem sep_mono (n : Nat) {lo lo' : Nat} (h : lo ≤ lo') : ∀ {l : List Stretch}, Sep n lo' l → Sep n lo l := by
  intro l
  cases l with
  | nil => intro _; trivial
  | cons s rest => intro c; exact ⟨Nat.le_trans h c.1, c.2⟩

theorem sep_stretches (base side : List Para) : ∀ (kept : List (Nat × Nat)) (i j : Nat), i ≤ base.length →
    Sep base.length i (stretches base side i j kept) := by
  intro kept
  induction kept with
  | nil =>
    intro i j h
    unfold stretches
    split
    · exact ⟨Nat.le_refl _, h, Nat.le_refl _, trivial⟩
    · trivial
  | cons pair rest ih =>
    obtain ⟨bi, sj⟩ := pair
    intro i j h
    unfold stretches
    split
    · rename_i c
      have r := ih (bi + 1) (sj + 1) (by omega)
      unfold between
      split
      · exact ⟨Nat.le_refl _, c.1, show bi ≤ base.length by omega, r⟩
      · exact sep_mono _ (by omega) r
    · exact ih i j h

/-- 每一塊各自切開、各自最多一筆插入 ⇒ 整邊在底稿裡，同一個位置最多一筆。 -/
theorem side_one (n : Nat) (f : Stretch → List Piece)
    (hf : ∀ s : Stretch, s.frm ≤ s.to → Covers s.frm s.to (f s) ∧ ∀ i, insertsAt i (f s) ≤ 1) :
    ∀ (l : List Stretch) (lo : Nat), Sep n lo l →
      (∀ p ∈ l.flatMap f, lo ≤ p.frm ∧ p.frm + p.len ≤ n) ∧ ∀ i, insertsAt i (l.flatMap f) ≤ 1 := by
  intro l
  induction l with
  | nil => intro lo _; exact ⟨fun p hp => by simp at hp, fun i => by simp [insertsAt]⟩
  | cons s rest ih =>
    intro lo h
    obtain ⟨h1, h2, h3, h4⟩ := h
    have here := hf s h2
    have b := (covers_bounds here.1).2
    have r := ih _ h4
    refine ⟨fun p hp => ?_, fun i => ?_⟩
    · rw [List.flatMap_cons] at hp
      rcases List.mem_append.mp hp with hp | hp
      · have := b p hp; omega
      · have := r.1 p hp; omega
    · rw [List.flatMap_cons, insertsAt_append]
      by_cases hi : i ≤ s.to
      · have : insertsAt i (rest.flatMap f) = 0 := insertsAt_zero _ _ fun p hp _ => by
          have := (r.1 p hp).1; omega
        have := here.2 i; omega
      · have : insertsAt i (f s) = 0 := insertsAt_zero _ _ fun p hp _ => by
          have := b p hp; omega
        have := r.2 i; omega

theorem linedSide_one (base : List Para) (ws : List Writer) (k : Nat) (w : Writer) :
    ∀ i, insertsAt i (linedSide base ws k w) ≤ 1 := by
  refine (side_one base.length _ (fun s h => ?_) _ 0 (sep_stretches _ _ _ _ _ (Nat.zero_le _))).2
  have l := linedPiece_keeps ((ws.map (alone base)).eraseIdx k) w s h
  refine ⟨l.1, one_of_noPair _ _ _ l.1 ?_⟩
  have weaken : ∀ xs : List Piece, Apart xs → NoPair xs := by
    intro xs
    induction xs with
    | nil => intro _; trivial
    | cons x xs ih =>
      intro a
      cases xs with
      | nil => trivial
      | cons y ys => exact ⟨fun c => a.1 ⟨Or.inl c.1, Or.inl c.2⟩, ih a.2⟩
  exact weaken _ l.2.2

theorem linedAll_one (base : List Para) (ws : List Writer) : ∀ o ∈ linedAll base ws, ∀ i, insertsAt i o ≤ 1 := by
  intro o ho
  obtain ⟨k, hk, rfl⟩ := List.mem_mapIdx.mp ho
  exact linedSide_one base ws k _

theorem cutSide_stretch (base : List Para) (ws : List Writer) (k : Nat) (w : Writer) (s : Stretch) (h : s.frm ≤ s.to) :
    let f := cutStretch ((linedAll base ws).eraseIdx k) w s.frm (linedPiece ((ws.map (alone base)).eraseIdx k) w s)
    Covers s.frm s.to f ∧ paragraphs f = s.now ∧ ∀ i, insertsAt i f ≤ 1 := by
  have l := linedPiece_keeps ((ws.map (alone base)).eraseIdx k) w s h
  have c := cutStretch_keeps ((linedAll base ws).eraseIdx k)
    (fun o ho => linedAll_one base ws o (List.mem_of_mem_eraseIdx ho)) w s.frm _ _ _ l.1 l.2.2
  exact ⟨c.1, c.2.1.trans l.2.1, c.2.2⟩

/-! ## 湊得回那一版 -/

theorem fill_gap (base : List Para) (to i a : Nat) (ps : List Piece) (h : i ≤ a) (ha : a ≤ to) (hp : ∀ p ∈ ps, a ≤ p.frm) :
    fill base to i ps = (base.drop i).take (a - i) ++ fill base to a ps := by
  have split : ∀ x : Nat, a ≤ x → (base.drop i).take (x - i) = (base.drop i).take (a - i) ++ (base.drop a).take (x - a) := by
    intro x hx
    have e : x - i = (a - i) + (x - a) := by omega
    have d : (base.drop i).drop (a - i) = base.drop a := by rw [List.drop_drop]; congr 1; omega
    rw [e, List.take_add, d]
  cases ps with
  | nil => exact split to ha
  | cons p ps =>
    simp only [fill]
    rw [split p.frm (hp p (by simp))]
    simp only [List.append_assoc]

theorem fill_covers (base : List Para) (to b : Nat) (rest : List Piece) (hb : b ≤ to) (hr : ∀ p ∈ rest, b ≤ p.frm) :
    ∀ (ps : List Piece) (i a : Nat), Covers a b ps → i ≤ a →
      fill base to i (ps ++ rest) = (base.drop i).take (a - i) ++ paragraphs ps ++ fill base to b rest := by
  intro ps
  induction ps with
  | nil =>
    intro i a h hi
    simp only [Covers] at h
    subst h
    simpa [paragraphs] using fill_gap base to i a rest hi hb hr
  | cons p ps ih =>
    intro i a h hi
    obtain ⟨hp, hrest⟩ := h
    subst hp
    have r := ih (p.frm + p.len) (p.frm + p.len) hrest (Nat.le_refl _)
    simp only [List.cons_append, fill, r, Nat.sub_self, List.take_zero, List.nil_append, paragraphs, List.flatMap_cons,
      List.append_assoc]

theorem fill_stretches (base side : List Para) (f : Stretch → List Piece)
    (hf : ∀ s : Stretch, s.frm ≤ s.to → Covers s.frm s.to (f s) ∧ paragraphs (f s) = s.now ∧ ∀ i, insertsAt i (f s) ≤ 1) :
    ∀ (kept : List (Nat × Nat)) (i j : Nat), i ≤ base.length →
      fill base base.length i ((stretches base side i j kept).flatMap f) = side.drop j := by
  intro kept
  induction kept with
  | nil =>
    intro i j h
    unfold stretches
    split
    · have c := hf ⟨i, base.length, side.drop j⟩ h
      have r := fill_covers base base.length base.length [] (Nat.le_refl _) (by simp) _ i i c.1 (Nat.le_refl _)
      simp only [List.append_nil] at r
      simp only [List.flatMap_cons, List.flatMap_nil, List.append_nil, r, c.2.1, Nat.sub_self, List.take_zero, List.nil_append,
        fill]
    · rename_i c
      have e : i = base.length := by omega
      have s : side.drop j = [] := List.drop_eq_nil_of_le (by omega)
      simp [fill, e, s]
  | cons pair rest ih =>
    obtain ⟨bi, sj⟩ := pair
    intro i j h
    unfold stretches
    split
    · rename_i c
      obtain ⟨c1, c2, c3, c4⟩ := c
      have later := (side_one base.length f (fun s hs => ⟨(hf s hs).1, (hf s hs).2.2⟩) _ _
        (sep_stretches base side rest (bi + 1) (sj + 1) (by omega))).1
      have r := ih (bi + 1) (sj + 1) (by omega)
      generalize hR : (stretches base side (bi + 1) (sj + 1) rest).flatMap f = R at later r
      have hs : sj < side.length := by
        rw [List.getElem?_eq_getElem c3] at c4
        exact (List.getElem?_eq_some_iff.mp c4.symm).1
      have same : base[bi] = side[sj] := by
        rw [List.getElem?_eq_getElem c3, List.getElem?_eq_getElem hs] at c4
        exact Option.some.inj c4
      -- 沒改的那一段，再接後面
      have tail : fill base base.length bi R = side.drop sj := by
        rw [fill_gap base base.length bi (bi + 1) R (by omega) (by omega) (fun p hp => (later p hp).1), r,
          List.drop_eq_getElem_cons c3, List.drop_eq_getElem_cons hs, same]
        have : bi + 1 - bi = 1 := by omega
        simp [this]
      have middle : (side.drop j).take (sj - j) ++ side.drop sj = side.drop j := by
        have : side.drop sj = (side.drop j).drop (sj - j) := by rw [List.drop_drop]; congr 1; omega
        rw [this, List.take_append_drop]
      rw [List.flatMap_append, hR]
      unfold between
      split
      · have s := hf ⟨i, bi, (side.drop j).take (sj - j)⟩ c1
        have q := fill_covers base base.length bi R (by omega) (fun p hp => by have := (later p hp).1; omega) _ i i s.1
          (Nat.le_refl _)
        simp only [List.flatMap_cons, List.flatMap_nil, List.append_nil, q, s.2.1, tail, Nat.sub_self, List.take_zero,
          List.nil_append, middle]
      · rename_i none
        have ei : i = bi := by omega
        have ej : j = sj := by omega
        simp only [List.flatMap_nil, List.nil_append, ei, ej, tail]
    · exact ih i j h

/-! ## 定理 -/

theorem cutSide_one (base : List Para) (ws : List Writer) (k : Nat) (w : Writer) :
    (∀ p ∈ cutSide base ws k w, p.frm + p.len ≤ base.length) ∧ ∀ i, insertsAt i (cutSide base ws k w) ≤ 1 := by
  have := side_one base.length _ (fun s h => ⟨(cutSide_stretch base ws k w s h).1, (cutSide_stretch base ws k w s h).2.2⟩)
    (stretchesOf base w) 0 (sep_stretches _ _ _ _ _ (Nat.zero_le _))
  exact ⟨fun p hp => (this.1 p hp).2, this.2⟩

/-- **配對守得住前提**：不管每一邊「哪一段沒改」「像不像」「種類一不一樣」「黏哪幾個」怎麼判斷、重播怎麼排，`Given` 都成立。 -/
theorem pairing_is_given (base : List Para) (ws : List Writer) (before : Nat × Nat → Nat × Nat → Bool) :
    Given base (cutSides base ws) (replayOrder before (cutSides base ws)) := by
  have side : ∀ s ∈ cutSides base ws, (∀ p ∈ s, p.frm + p.len ≤ base.length) ∧ ∀ i, insertsAt i s ≤ 1 := by
    intro s hs
    obtain ⟨k, hk, rfl⟩ := List.mem_mapIdx.mp hs
    exact cutSide_one base ws k _
  refine ⟨fun s hs => (side s hs).1, fun s hs p hp q hq lp lq e => ?_, fun k p hp lp => ?_⟩
  · have one := (side s hs).2 p.frm
    unfold insertsAt at one
    have mp : p ∈ s.filter fun x => x.len == 0 && x.frm == p.frm := List.mem_filter.mpr ⟨hp, by simp [lp]⟩
    have mq : q ∈ s.filter fun x => x.len == 0 && x.frm == p.frm := List.mem_filter.mpr ⟨hq, by simp [lq, e]⟩
    have same : ∀ l : List Piece, l.length ≤ 1 → p ∈ l → q ∈ l → p = q := by
      intro l hl a b
      cases l with
      | nil => cases a
      | cons x t =>
        cases t with
        | nil => rw [List.mem_singleton.mp a, List.mem_singleton.mp b]
        | cons y t => simp at hl
    exact same _ one mp mq
  · unfold replayOrder
    rw [List.mem_mergeSort]
    refine List.mem_flatMap.mpr ⟨k, List.mem_range.mpr (lt_of_mem_getD hp), List.mem_map.mpr ⟨p, ?_, rfl⟩⟩
    exact List.mem_filter.mpr ⟨hp, by simp [lp]⟩

/-- **配對湊得回整篇**：切出來的小段換掉底稿，得回每一邊寫的那一版，一段不多不少、順序相同。 -/
theorem pairing_rebuilds (base : List Para) (ws : List Writer) :
    (cutSides base ws).map (textOf base) = ws.map Writer.text := by
  apply List.ext_getElem?
  intro k
  simp only [cutSides, List.getElem?_map, List.getElem?_mapIdx, Option.map_map]
  cases ws[k]? with
  | none => rfl
  | some w =>
    simp only [Option.map_some, Function.comp, textOf, cutSide, stretchesOf]
    rw [fill_stretches base w.text _ (fun s h => cutSide_stretch base ws k w s h) _ 0 0 (Nat.zero_le _), List.drop_zero]

/-- 有人寫、底稿沒有的段落，一定在某一個小段裡。 -/
theorem written_in_piece (base : List Para) (ws : List Writer) (w : Writer) (hw : w ∈ ws) (u : Para) (hu : u ∈ w.text)
    (new : u ∉ base) : ∃ k, ∃ p ∈ (cutSides base ws).getD k [], u ∈ p.now := by
  have : w.text ∈ (cutSides base ws).map (textOf base) := by
    rw [pairing_rebuilds]; exact List.mem_map.mpr ⟨w, hw, rfl⟩
  obtain ⟨s, hs, e⟩ := List.mem_map.mp this
  obtain ⟨k, hk, hsk⟩ := List.mem_iff_getElem.mp hs
  rw [← e] at hu
  rcases base_mem_fill base _ u _ _ hu with c | ⟨p, hp, hpu⟩
  · exact absurd c new
  · refine ⟨k, p, ?_, hpu⟩
    rw [List.getD_eq_getElem?_getD, List.getElem?_eq_getElem hk, hsk]
    exact hp

/-- **猜錯也不掉字**：任何猜測合出來的答案，每一版寫的新段落不是在內文，就在給人選的版本裡。 -/
theorem any_guess_keeps_words (base : List Para) (ws : List Writer) (before : Nat × Nat → Nat × Nat → Bool) (asks : List Ask)
    (reject : Bool) (a : Answer)
    (h : merge base (cutSides base ws) (replayOrder before (cutSides base ws)) asks reject = some a)
    (w : Writer) (hw : w ∈ ws) (u : Para) (hu : u ∈ w.text) (new : u ∉ base) : u ∈ a.merged ∨ ∃ v ∈ a.offered, u ∈ v := by
  obtain ⟨k, p, hp, hpu⟩ := written_in_piece base ws w hw u hu new
  exact written_is_shown_or_offered base _ _ asks reject a h (pairing_is_given base ws before) k p hp u hpu

/-- **猜錯也不假裝合好**：任何猜測說「已合併」時，每一版寫的新段落都在內文裡。 -/
theorem any_guess_clean_shows_all (base : List Para) (ws : List Writer) (before : Nat × Nat → Nat × Nat → Bool) (asks : List Ask)
    (reject : Bool) (a : Answer)
    (h : merge base (cutSides base ws) (replayOrder before (cutSides base ws)) asks reject = some a) (hc : a.clean = true)
    (w : Writer) (hw : w ∈ ws) (u : Para) (hu : u ∈ w.text) (new : u ∉ base) : u ∈ a.merged := by
  obtain ⟨k, p, hp, hpu⟩ := written_in_piece base ws w hw u hu new
  exact clean_shows_all_written base _ _ asks reject a h hc (pairing_is_given base ws before) k p hp u hpu

/-- **猜錯也不多抄**：答案裡每一段出現的次數，不超過底稿或某一版整篇裡的次數。 -/
theorem any_guess_copies_nothing (base : List Para) (ws : List Writer) (before : Nat × Nat → Nat × Nat → Bool) (asks : List Ask)
    (reject : Bool) (a : Answer)
    (h : merge base (cutSides base ws) (replayOrder before (cutSides base ws)) asks reject = some a) (u : Para) (hu : u ∈ a.merged) :
    ∃ input ∈ base :: ws.map Writer.text, a.merged.count u ≤ input.count u := by
  have := shown_no_more_than_written base _ _ asks reject a h u hu
  rwa [pairing_rebuilds] at this

/-- 底稿只有一份、每一邊都還有的東西，至少要顯示一份。 -/
theorem fewestShown_once (was : Nat) (held : List Nat) (once : was ≤ 1) (some_side : held ≠ []) (all : ∀ m ∈ held, 0 < m) :
    0 < fewestShown was held := by
  have none_out : (held.map (was - ·)).sum = 0 := by
    clear some_side
    induction held with
    | nil => rfl
    | cons x xs ih =>
      have := all x (List.mem_cons_self ..)
      have rest := ih fun m hm => all m (List.mem_cons_of_mem _ hm)
      rw [List.map_cons, List.sum_cons, rest]
      omega
  obtain ⟨least, e⟩ : ∃ least, held.min? = some least := by
    cases held with
    | nil => exact absurd rfl some_side
    | cons x xs => exact ⟨_, rfl⟩
  have pos : 0 < least := all least (List.min?_mem (fun a b => by omega) e)
  unfold fewestShown
  rw [none_out, e, Option.getD_some]
  omega

/-- **每一版都留著、底稿裡只有一份的段落，猜錯也不會從內文消失**。守這一條的是出口檢查（`breaksParagraphs`）與整篇退回時顯示第一版，不是組合的步驟。
底稿裡同樣的段落有好幾份時不在這句裡：兩邊可能各拿走不同的一份，答案本來就可以比每一邊都少。 -/
theorem any_guess_keeps_held (base : List Para) (ws : List Writer) (before : Nat × Nat → Nat × Nat → Bool) (asks : List Ask)
    (reject : Bool) (a : Answer) (u : Para) (some_writer : ws ≠ []) (held : ∀ w ∈ ws, u ∈ w.text) (once : base.count u ≤ 1)
    (h : merge base (cutSides base ws) (replayOrder before (cutSides base ws)) asks reject = some a) : u ∈ a.merged := by
  have texts : ∀ t ∈ (cutSides base ws).map (textOf base), u ∈ t := by
    intro t ht
    rw [pairing_rebuilds] at ht
    obtain ⟨w, hw, rfl⟩ := List.mem_map.1 ht
    exact held w hw
  obtain ⟨t, ts, e⟩ : ∃ t ts, (cutSides base ws).map (textOf base) = t :: ts := by
    rw [pairing_rebuilds]
    cases ws with
    | nil => exact absurd rfl some_writer
    | cons w more => exact ⟨_, _, rfl⟩
  have first : u ∈ (whole base (cutSides base ws)).merged := by
    unfold whole
    dsimp only
    rw [e]
    exact texts t (e ▸ List.mem_cons_self ..)
  unfold merge at h
  dsimp only at h
  split at h
  · cases h
  · split at h
    · cases h; exact first
    · split at h
      · cases h; exact first
      · rename_i out _ keeps
        cases h
        show u ∈ out
        apply Classical.byContradiction
        intro gone
        apply keeps
        rw [Bool.or_eq_true]
        refine .inr ?_
        unfold breaksParagraphs
        have ht : u ∈ t := texts t (e ▸ List.mem_cons_self ..)
        refine List.any_eq_true.2 ⟨t, e ▸ List.mem_cons_self .., List.any_eq_true.2 ⟨u, ht, ?_⟩⟩
        have none_shown : out.count u = 0 := List.count_eq_zero.2 gone
        rw [Bool.or_eq_true]
        refine .inr ?_
        rw [decide_eq_true_eq, none_shown]
        refine fewestShown_once _ _ once ?_ ?_
        · rw [e]; simp
        · intro m hm
          obtain ⟨o, ho, rfl⟩ := List.mem_map.1 hm
          exact List.count_pos_iff.2 (texts o ho)

/-! ## 段落裡的行 -/

theorem agreed_side (tok : Para → List String) (base : List Para) (sides proposal : List (List Para)) (reads : Bool) (k : Nat)
    (hk : k < sides.length) :
    (agreeLines tok base sides proposal reads).getD k [] = sides.getD k []
    ∨ ((agreeLines tok base sides proposal reads).getD k [] = proposal.getD k []
      ∧ gainsOk tok base (sides.getD k []) (proposal.getD k []) (sides.eraseIdx k) = true
      ∧ losesOk tok base (sides.getD k []) (proposal.getD k []) (sides.eraseIdx k) = true) := by
  unfold agreeLines
  split
  · rename_i h
    simp only [Bool.and_eq_true, List.all_eq_true] at h
    exact Or.inr ⟨rfl, h.2 k (List.mem_range.mpr hk)⟩
  · exact Or.inl rfl

/-- **逐行合完，不少字**：哪一段認成哪一段、逐行合出什麼都任意；收下來的每一邊，少掉的字不多於別邊刪掉的。 -/
theorem agreed_keeps_words (tok : Para → List String) (base : List Para) (sides proposal : List (List Para)) (reads : Bool)
    (k : Nat) (hk : k < sides.length) (x : String) :
    held tok (sides.getD k []) x ≤ held tok ((agreeLines tok base sides proposal reads).getD k []) x
      + ((sides.eraseIdx k).map fun o => held tok base x - held tok o x).sum := by
  rcases agreed_side tok base sides proposal reads k hk with e | ⟨e, _, l⟩
  · rw [e]; omega
  · rw [e]
    by_cases m : x ∈ (sides.getD k []).flatMap tok
    · exact of_decide_eq_true (List.all_eq_true.mp l x m)
    · have : held tok (sides.getD k []) x = 0 := List.count_eq_zero.mpr m
      omega

/-- **逐行合完，不多字**：多出的字不多於別邊打的。 -/
theorem agreed_adds_no_words (tok : Para → List String) (base : List Para) (sides proposal : List (List Para)) (reads : Bool)
    (k : Nat) (hk : k < sides.length) (x : String) :
    held tok ((agreeLines tok base sides proposal reads).getD k []) x ≤ held tok (sides.getD k []) x
      + ((sides.eraseIdx k).map fun o => held tok o x - held tok base x).sum := by
  rcases agreed_side tok base sides proposal reads k hk with e | ⟨e, g, _⟩
  · rw [e]; omega
  · rw [e]
    by_cases m : x ∈ (proposal.getD k []).flatMap tok
    · exact of_decide_eq_true (List.all_eq_true.mp g x m)
    · have : held tok (proposal.getD k []) x = 0 := List.count_eq_zero.mpr m
      omega

end Onden.ParagraphMerge
