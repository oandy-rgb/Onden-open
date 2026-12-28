import Onden.ParagraphMerge

/-!
段落合併模型（`ParagraphMerge.lean`）的性質。前提都寫在定理上；「哪一段對應哪一段」、插入的先後、
哪幾段刪掉的段落又出現要改成問人、另外那些讀字的檢查要不要退回，都是任意的輸入。
-/
namespace Onden.ParagraphMerge

/-! ## ① 同一組版本、同一個順序，每台算出同一份 -/

/-- 一台的配對方法：看底稿和各版本，給出各邊改了哪裡、插入的先後、要不要退回。 -/
abbrev Pairing := List Para → List (List Para) → List Side × List (Nat × Nat) × List Ask × Bool

def mergeWith (pair : Pairing) (base : List Para) (versions : List (List Para)) : Option Answer :=
  let r := pair base versions
  merge base r.1 r.2.1 r.2.2.1 r.2.2.2

/-- 兩台拿到同一份底稿、同樣順序的同一組版本，配對方法在這組輸入上給一樣的東西（不看時鐘、亂數、自己是誰），答案就一樣。 -/
theorem same_inputs_same_answer (p q : Pairing) (base : List Para) (versions : List (List Para))
    (h : p base versions = q base versions) : mergeWith p base versions = mergeWith q base versions := by
  unfold mergeWith; rw [h]

/-! ## ② 切段之後仍然剛好切開 -/

theorem covers_append {xs ys : List Piece} : ∀ {a b c : Nat}, Covers a b xs → Covers b c ys → Covers a c (xs ++ ys) := by
  induction xs with
  | nil => intro a b c h h'; simp only [Covers] at h; subst h; simpa using h'
  | cons x xs ih => intro a b c h h'; exact ⟨h.1, ih h.2 h'⟩

theorem paragraphs_append (xs ys : List Piece) : paragraphs (xs ++ ys) = paragraphs xs ++ paragraphs ys := by
  simp [paragraphs]

theorem covers_of_coversB {ps : List Piece} : ∀ {a b : Nat}, coversB a b ps = true → Covers a b ps := by
  induction ps with
  | nil => intro a b h; simpa [coversB, Covers] using h
  | cons p ps ih =>
    intro a b h
    simp only [coversB, Bool.and_eq_true, beq_iff_eq] at h
    exact ⟨h.1, ih h.2⟩

theorem covers_filter_nonEmpty {ps : List Piece} : ∀ {a b : Nat}, Covers a b ps → Covers a b (ps.filter nonEmpty) := by
  induction ps with
  | nil => intro a b h; simpa using h
  | cons p ps ih =>
    intro a b h
    by_cases hp : nonEmpty p = true
    · rw [List.filter_cons_of_pos hp]; exact ⟨h.1, ih h.2⟩
    · rw [List.filter_cons_of_neg hp]
      have hlen : p.len = 0 := by
        cases hl : p.len with
        | zero => rfl
        | succ n => exact absurd (by simp [nonEmpty, hl]) hp
      have h2 := h.2
      rw [hlen, Nat.add_zero] at h2
      exact ih h2

theorem paragraphs_filter_nonEmpty (ps : List Piece) : paragraphs (ps.filter nonEmpty) = paragraphs ps := by
  induction ps with
  | nil => rfl
  | cons p ps ih =>
    by_cases hp : nonEmpty p = true
    · rw [List.filter_cons_of_pos hp]
      simp only [paragraphs, List.flatMap_cons] at ih ⊢
      rw [ih]
    · rw [List.filter_cons_of_neg hp, ih]
      have : p.now = [] := by
        cases hn : p.now with
        | nil => rfl
        | cons x xs => exact absurd (by simp [nonEmpty, hn]) hp
      simp [paragraphs, this]

theorem covers_cutLike {ts : List Piece} : ∀ {a b : Nat} (l : List Para), Covers a b ts → Covers a b (cutLike l ts) := by
  induction ts with
  | nil => intro a b l h; simpa [cutLike] using h
  | cons t ts ih => intro a b l h; exact ⟨h.1, ih _ h.2⟩

theorem paragraphs_cutLike (ts : List Piece) : ∀ l : List Para, paragraphs (cutLike l ts) = l.take (paragraphs ts).length := by
  induction ts with
  | nil => intro l; simp [cutLike, paragraphs]
  | cons t ts ih =>
    intro l
    have h : paragraphs (t :: ts) = t.now ++ paragraphs ts := by simp [paragraphs]
    have h' : paragraphs (cutLike l (t :: ts)) = l.take t.now.length ++ paragraphs (cutLike (l.drop t.now.length) ts) := by
      simp [cutLike, paragraphs]
    rw [h', ih, h, List.length_append, List.take_add]

theorem findRun_spec {wrote now : List Para} {k : Nat} (h : findRun wrote now = some k) :
    (now.drop k).take wrote.length = wrote := by
  have := List.find?_some h
  simpa using this

theorem cutBy_spec {piece : Piece} {theirs r : List Piece} (h : cutBy piece theirs = some r)
    (hc : Covers piece.frm (piece.frm + piece.len) theirs) :
    Covers piece.frm (piece.frm + piece.len) r ∧ paragraphs r = piece.now := by
  unfold cutBy at h
  simp only at h
  split at h
  · cases h
  · cases hk : findRun (paragraphs theirs) piece.now with
    | none => rw [hk] at h; cases h
    | some k =>
      rw [hk] at h
      simp only [Option.map_some, Option.some.injEq] at h
      subst h
      constructor
      · apply covers_filter_nonEmpty
        refine ⟨rfl, ?_⟩
        refine covers_append (b := piece.frm + piece.len) (covers_cutLike _ ?_) ⟨rfl, by simp [Covers]⟩
        simpa using hc
      · rw [paragraphs_filter_nonEmpty]
        have hsplit : ∀ x y z : Piece, ∀ m : List Piece, paragraphs (x :: m ++ [z]) = x.now ++ paragraphs m ++ z.now := by
          intro x _ z m; simp [paragraphs]
        rw [hsplit _ ⟨0, 0, []⟩, paragraphs_cutLike, findRun_spec hk]
        have hrun := findRun_spec hk
        have : piece.now.drop (k + (paragraphs theirs).length) = (piece.now.drop k).drop (paragraphs theirs).length := by
          rw [List.drop_drop]
        rw [this]
        conv => rhs; rw [← List.take_append_drop k piece.now, ← List.take_append_drop (paragraphs theirs).length (piece.now.drop k)]
        rw [hrun, List.append_assoc]

/-- 一個小段照另一邊切完，切出來的仍然剛好切開它原來那幾段底稿，寫的字一段不多、一段不少。另一邊給什麼都一樣。 -/
theorem cutAsHeld_covers (others : List (List Piece)) (piece : Piece) :
    Covers piece.frm (piece.frm + piece.len) (cutAsHeld others piece) ∧ paragraphs (cutAsHeld others piece) = piece.now := by
  have self : Covers piece.frm (piece.frm + piece.len) [piece] ∧ paragraphs [piece] = piece.now :=
    ⟨⟨rfl, by simp [Covers]⟩, by simp [paragraphs]⟩
  unfold cutAsHeld
  split
  · exact self
  · cases h : (others.findSome? fun other =>
        if coversB piece.frm (piece.frm + piece.len) (theirsAt other piece.frm piece.len)
        then cutBy piece (theirsAt other piece.frm piece.len) else none) with
    | none => simpa [h] using self
    | some r =>
      simp only [h, Option.getD_some]
      obtain ⟨other, _, ho⟩ := List.exists_of_findSome?_eq_some h
      split at ho
      · rename_i hc; exact cutBy_spec ho (covers_of_coversB hc)
      · cases ho

/-- **②**：一邊的小段剛好切開 `[a, b)`，整串過一次 `cutAsHeld` 之後仍然是。 -/
theorem cutPieces_covers (others : List (List Piece)) : ∀ (ps : List Piece) (a b : Nat), Covers a b ps →
    Covers a b (ps.flatMap (cutAsHeld others)) ∧ paragraphs (ps.flatMap (cutAsHeld others)) = paragraphs ps := by
  intro ps
  induction ps with
  | nil => intro a b h; exact ⟨by simpa using h, by simp⟩
  | cons p ps ih =>
    intro a b h
    obtain ⟨hp, hrest⟩ := h
    subst hp
    have h1 := cutAsHeld_covers others p
    have h2 := ih _ _ hrest
    rw [List.flatMap_cons]
    refine ⟨covers_append h1.1 h2.1, ?_⟩
    rw [paragraphs_append, h1.2, h2.2]
    simp [paragraphs]

theorem group_covers (rest : List (Piece × Nat)) : ∀ (cur : Piece) (n a b : Nat), Covers a b (cur :: rest.map Prod.fst) →
    Covers a b (group cur n rest) ∧ paragraphs (group cur n rest) = paragraphs (cur :: rest.map Prod.fst) := by
  induction rest with
  | nil =>
    intro cur n a b h
    cases n <;> exact ⟨h, rfl⟩
  | cons q rest ih =>
    obtain ⟨q, m⟩ := q
    intro cur n a b h
    cases n with
    | zero =>
      have := ih q m (a + cur.len) b h.2
      refine ⟨⟨h.1, this.1⟩, ?_⟩
      have p2 := this.2
      simp only [paragraphs, group, List.flatMap_cons, List.map_cons] at p2 ⊢
      rw [p2]
    | succ n =>
      have hq : q.frm = a + cur.len := h.2.1
      have hrest : Covers (a + cur.len + q.len) b (rest.map Prod.fst) := by
        have := h.2.2; exact this
      have hg : Covers a b (glue cur q :: rest.map Prod.fst) :=
        ⟨h.1, by simpa [glue, Nat.add_assoc] using hrest⟩
      have := ih (glue cur q) (max n m) a b hg
      refine ⟨this.1, ?_⟩
      have p2 := this.2
      simp only [group]
      rw [p2]
      simp [paragraphs, glue, List.append_assoc]

/-- **②**（`bound` 的最後一步）：不管哪幾個小段被黏在一起，黏完仍然剛好切開。 -/
theorem groupAll_covers (ps : List (Piece × Nat)) (a b : Nat) (h : Covers a b (ps.map Prod.fst)) :
    Covers a b (groupAll ps) ∧ paragraphs (groupAll ps) = paragraphs (ps.map Prod.fst) := by
  cases ps with
  | nil => exact ⟨h, rfl⟩
  | cons p rest => exact group_covers rest p.1 p.2 a b h

/-! ### 舊寫法的反例（2026-12-27）

底稿 `甲乙丙丁`。一邊把第 1–2 段（乙丙）改成四段 `一二三四`，另一邊把第 2–3 段（丙丁）改成三段 `一二三`：
段數一樣是兩段，但不是同樣的兩段。 -/
def oldMine : Piece := ⟨1, 2, ["一", "二", "三", "四"]⟩
def oldTheirs : List Piece := [⟨2, 2, ["一", "二", "三"]⟩]

/-- 只比段數：切出來的小段從第 2 段起算，第 1 段（乙）沒有人換掉它，被改掉的段落就回來了。 -/
theorem by_count_loses_cover : ¬ Covers 1 3 (cutAsHeldByCount [oldTheirs] oldMine) := by
  have h : cutAsHeldByCount [oldTheirs] oldMine = [⟨2, 2, ["一", "二", "三"]⟩, ⟨3, 0, ["四"]⟩] := by decide
  rw [h]; intro c; exact absurd c.1 (by decide)

/-- 現在的寫法：另一邊沒有剛好切開第 1–2 段，整塊不動。 -/
theorem tiled_keeps_piece : cutAsHeld [oldTheirs] oldMine = [oldMine] := by decide

/-! ## ③④ 寫進去的字不是在內文就是在選項裡 -/

theorem mem_insertByFrm (x y : Piece) (l : List Piece) : y ∈ insertByFrm x l ↔ y = x ∨ y ∈ l := by
  induction l with
  | nil => simp [insertByFrm]
  | cons z zs ih =>
    unfold insertByFrm
    split
    · simp
    · simp only [List.mem_cons, ih]
      constructor
      · rintro (h | h | h)
        · exact Or.inr (Or.inl h)
        · exact Or.inl h
        · exact Or.inr (Or.inr h)
      · rintro (h | h | h)
        · exact Or.inr (Or.inl h)
        · exact Or.inl h
        · exact Or.inr (Or.inr h)

def Sorted (l : List Piece) : Prop := l.Pairwise fun a b => a.frm ≤ b.frm

theorem sorted_insertByFrm (x : Piece) (l : List Piece) (h : Sorted l) : Sorted (insertByFrm x l) := by
  induction l with
  | nil => simp [insertByFrm, Sorted]
  | cons z zs ih =>
    unfold insertByFrm
    have hz := List.pairwise_cons.mp h
    split
    · rename_i hlt
      refine List.pairwise_cons.mpr ⟨?_, h⟩
      intro a ha
      rcases List.mem_cons.mp ha with rfl | ha
      · exact Nat.le_of_lt hlt
      · exact Nat.le_trans (Nat.le_of_lt hlt) (hz.1 a ha)
    · rename_i hge
      refine List.pairwise_cons.mpr ⟨?_, ih hz.2⟩
      intro a ha
      rcases (mem_insertByFrm x a zs).mp ha with rfl | ha
      · exact Nat.le_of_not_lt hge
      · exact hz.1 a ha

theorem sorted_foldr (l : List Piece) : Sorted (l.foldr insertByFrm []) ∧ ∀ y, y ∈ l.foldr insertByFrm [] ↔ y ∈ l := by
  induction l with
  | nil => simp [Sorted]
  | cons x xs ih =>
    refine ⟨sorted_insertByFrm _ _ ih.1, fun y => ?_⟩
    simp [mem_insertByFrm, ih.2 y]

/-- 一塊接一塊、都在位置 `i` 之後、彼此不重疊。 -/
def Ordered : Nat → List Span → Prop
  | _, [] => True
  | i, sp :: rest => i ≤ sp.frm ∧ sp.frm < sp.to ∧ Ordered sp.to rest

theorem sweep_spec (ps : List Piece) : ∀ (cur : Span) (i : Nat), i ≤ cur.frm → cur.frm < cur.to → Sorted ps →
    (∀ p ∈ ps, cur.frm ≤ p.frm ∧ 0 < p.len) →
    Ordered i (sweep cur ps) ∧
    (∃ sp ∈ sweep cur ps, sp.frm = cur.frm ∧ cur.to ≤ sp.to) ∧
    (∀ p ∈ ps, ∃ sp ∈ sweep cur ps, sp.frm ≤ p.frm ∧ p.frm + p.len ≤ sp.to) := by
  induction ps with
  | nil =>
    intro cur i hi hlt _ _
    exact ⟨⟨hi, hlt, trivial⟩, ⟨cur, by simp [sweep], rfl, Nat.le_refl _⟩, by simp⟩
  | cons p ps ih =>
    intro cur i hi hlt hs hall
    have hs' := List.pairwise_cons.mp hs
    have hp := hall p (by simp)
    unfold sweep
    split
    · have hall' : ∀ q ∈ ps, cur.frm ≤ q.frm ∧ 0 < q.len := fun q hq => hall q (List.mem_cons_of_mem _ hq)
      have := ih ⟨cur.frm, max cur.to (p.frm + p.len)⟩ i hi (Nat.lt_of_lt_of_le hlt (Nat.le_max_left _ _)) hs'.2 hall'
      obtain ⟨o, ⟨sp, hsp, hf, ht⟩, rest⟩ := this
      refine ⟨o, ⟨sp, hsp, hf, Nat.le_trans (Nat.le_max_left _ _) ht⟩, ?_⟩
      intro q hq
      rcases List.mem_cons.mp hq with rfl | hq
      · exact ⟨sp, hsp, by rw [hf]; exact hp.1, Nat.le_trans (Nat.le_max_right _ _) ht⟩
      · exact rest q hq
    · rename_i hge
      have hge' : cur.to ≤ p.frm := Nat.le_of_not_lt hge
      have hall' : ∀ q ∈ ps, p.frm ≤ q.frm ∧ 0 < q.len :=
        fun q hq => ⟨hs'.1 q hq, (hall q (List.mem_cons_of_mem _ hq)).2⟩
      have := ih ⟨p.frm, p.frm + p.len⟩ cur.to hge' (Nat.lt_add_of_pos_right hp.2) hs'.2 hall'
      obtain ⟨o, ⟨sp, hsp, hf, ht⟩, rest⟩ := this
      refine ⟨⟨hi, hlt, o⟩, ⟨cur, by simp, rfl, Nat.le_refl _⟩, ?_⟩
      intro q hq
      rcases List.mem_cons.mp hq with rfl | hq
      · exact ⟨sp, List.mem_cons_of_mem _ hsp, by rw [hf]; exact Nat.le_refl _, ht⟩
      · obtain ⟨s, hs1, hs2⟩ := rest q hq
        exact ⟨s, List.mem_cons_of_mem _ hs1, hs2⟩

theorem mem_replaced (sides : List Side) (p : Piece) : p ∈ replaced sides ↔ (∃ s ∈ sides, p ∈ s) ∧ p.len ≠ 0 := by
  unfold replaced
  rw [(sorted_foldr _).2]
  simp only [List.mem_filter, List.mem_flatten, bne_iff_ne]

/-- 各塊照順序、不重疊，而且每一個換掉底稿的小段整段落在某一塊裡。 -/
theorem spans_spec (sides : List Side) :
    Ordered 0 (spansOf (replaced sides)) ∧
    ∀ p ∈ replaced sides, ∃ sp ∈ spansOf (replaced sides), sp.frm ≤ p.frm ∧ p.frm + p.len ≤ sp.to := by
  have hs : Sorted (replaced sides) := (sorted_foldr _).1
  have hpos : ∀ p ∈ replaced sides, 0 < p.len := fun p hp => Nat.pos_of_ne_zero ((mem_replaced sides p).mp hp).2
  revert hs hpos
  generalize replaced sides = l
  intro hs hpos
  cases l with
  | nil => exact ⟨trivial, by simp⟩
  | cons p ps =>
    have hs' := List.pairwise_cons.mp hs
    have hp := hpos p (by simp)
    have := sweep_spec ps ⟨p.frm, p.frm + p.len⟩ 0 (Nat.zero_le _) (Nat.lt_add_of_pos_right hp) hs'.2
      (fun q hq => ⟨hs'.1 q hq, hpos q (List.mem_cons_of_mem _ hq)⟩)
    obtain ⟨o, ⟨sp, hsp, hf, ht⟩, rest⟩ := this
    refine ⟨o, fun q hq => ?_⟩
    rcases List.mem_cons.mp hq with rfl | hq
    · exact ⟨sp, hsp, by rw [hf]; exact Nat.le_refl _, ht⟩
    · exact rest q hq

theorem body_infix (base : List Para) (ins : Nat → List Para) (body : Span → List Para) :
    ∀ (spans : List Span) (i : Nat) (sp : Span), sp ∈ spans → body sp <:+: walk base ins body i spans := by
  intro spans
  induction spans with
  | nil => intro i sp h; cases h
  | cons s rest ih =>
    intro i sp h
    rcases List.mem_cons.mp h with rfl | h
    · exact ⟨plain base ins i (sp.frm - i) ++ ins sp.frm, walk base ins body sp.to rest, by simp [walk]⟩
    · exact (ih s.to sp h).trans (List.suffix_append _ _).isInfix

theorem ins_in_plain (base : List Para) (ins : Nat → List Para) (i k p : Nat) (h : i ≤ p) (h' : p < i + k) :
    ∀ u ∈ ins p, u ∈ plain base ins i k := by
  intro u hu
  refine List.mem_flatMap.mpr ⟨p, ?_, List.mem_append_left _ hu⟩
  rw [List.mem_range']
  exact ⟨p - i, by omega, by omega⟩

/-- 不在任何一塊裡面的位置，插在那裡的段落一定寫進內文。 -/
theorem ins_in_walk (base : List Para) (ins : Nat → List Para) (body : Span → List Para) :
    ∀ (spans : List Span) (i p : Nat), Ordered i spans → i ≤ p → p ≤ base.length → inside spans p = false →
      ∀ u ∈ ins p, u ∈ walk base ins body i spans := by
  intro spans
  induction spans with
  | nil =>
    intro i p _ h h' _ u hu
    exact ins_in_plain base ins i _ p h (by omega) u hu
  | cons sp rest ih =>
    intro i p ho h h' hin u hu
    obtain ⟨_, hlt, ho'⟩ := ho
    simp only [inside, List.any_cons, Bool.or_eq_false_iff, decide_eq_false_iff_not] at hin
    simp only [walk, List.mem_append]
    by_cases h1 : p < sp.frm
    · exact Or.inl (Or.inl (Or.inl (ins_in_plain base ins i _ p h (by omega) u hu)))
    · by_cases h2 : p = sp.frm
      · subst h2; exact Or.inl (Or.inl (Or.inr hu))
      · have h3 : sp.to ≤ p := by
          have := hin.1; omega
        exact Or.inr (ih sp.to p ho' h3 h' hin.2 u hu)

theorem mem_fill (base : List Para) (to : Nat) (u : Para) (p : Piece) (hu : u ∈ p.now) :
    ∀ (ps : List Piece) (i : Nat), p ∈ ps → u ∈ fill base to i ps := by
  intro ps
  induction ps with
  | nil => intro i h; cases h
  | cons q qs ih =>
    intro i h
    simp only [fill, List.mem_append]
    rcases List.mem_cons.mp h with rfl | h
    · exact Or.inl (Or.inr hu)
    · exact Or.inr (ih _ h)

theorem mem_addRun_left (here run : List Para) (u : Para) (h : u ∈ here) : u ∈ addRun here run :=
  List.mem_append_left _ h

theorem mem_addFrom (here : List Para) (u : Para) (h : here.count u = 0) :
    ∀ (run seen : List Para), u ∈ run → u ∈ addFrom here seen run := by
  intro run
  induction run with
  | nil => intro seen hu; cases hu
  | cons x xs ih =>
    intro seen hu
    simp only [addFrom, List.mem_append]
    rcases List.mem_cons.mp hu with rfl | hu
    · left
      have : here.count u < (seen ++ [u]).count u := by
        rw [h, List.count_append, List.count_singleton_self]; omega
      rw [if_pos this]; simp
    · exact Or.inr (ih _ hu)

theorem mem_addRun_right (here run : List Para) (u : Para) (h : u ∈ run) : u ∈ addRun here run := by
  by_cases hh : u ∈ here
  · exact mem_addRun_left _ _ _ hh
  · exact List.mem_append_right _ (mem_addFrom here u (List.count_eq_zero.mpr hh) run [] h)

theorem mem_foldl_addRun (f : Nat × Nat → List Para) (u : Para) : ∀ (runs : List (Nat × Nat)) (here : List Para),
    (u ∈ here ∨ ∃ r ∈ runs, u ∈ f r) → u ∈ runs.foldl (fun h r => addRun h (f r)) here := by
  intro runs
  induction runs with
  | nil =>
    intro here h
    rcases h with h | ⟨r, hr, _⟩
    · exact h
    · cases hr
  | cons x xs ih =>
    intro here h
    simp only [List.foldl_cons]
    refine ih _ ?_
    rcases h with h | ⟨r, hr, hu⟩
    · exact Or.inl (mem_addRun_left _ _ _ h)
    · rcases List.mem_cons.mp hr with rfl | hr
      · exact Or.inl (mem_addRun_right _ _ _ hu)
      · exact Or.inr ⟨r, hr, hu⟩

/-- 配對要守的兩件事，加上插入的先後列得齊。這些是**前提**，模型不證配對做得到。 -/
structure Given (base : List Para) (sides : List Side) (order : List (Nat × Nat)) : Prop where
  /-- 每個小段都在底稿裡。 -/
  within : ∀ s ∈ sides, ∀ p ∈ s, p.frm + p.len ≤ base.length
  /-- 同一邊在同一個位置只有一筆插入。 -/
  oneInsert : ∀ s ∈ sides, ∀ p ∈ s, ∀ q ∈ s, p.len = 0 → q.len = 0 → p.frm = q.frm → p = q
  /-- 每一筆插入在先後裡。 -/
  ordered : ∀ k, ∀ p ∈ sides.getD k [], p.len = 0 → (p.frm, k) ∈ order

theorem getD_mem {sides : List Side} {k : Nat} (hk : k < sides.length) : sides.getD k [] ∈ sides := by
  rw [List.getD_eq_getElem?_getD, List.getElem?_eq_getElem hk]; exact List.getElem_mem hk

theorem lt_of_mem_getD {sides : List Side} {k : Nat} {p : Piece} (h : p ∈ sides.getD k []) : k < sides.length := by
  rcases Nat.lt_or_ge k sides.length with hk | hk
  · exact hk
  · rw [List.getD_eq_getElem?_getD, List.getElem?_eq_none hk] at h; cases h

theorem mem_versions {base : List Para} {sides : List Side} {sp : Span} {k : Nat} {p : Piece}
    (hp : p ∈ mine (sides.getD k []) sp) : sideOfSpan base (sides.getD k []) sp ∈ versions base sides sp := by
  have hm : p ∈ sides.getD k [] := (List.mem_filter.mp hp).1
  refine List.mem_map.mpr ⟨k, List.mem_filter.mpr ⟨List.mem_range.mpr (lt_of_mem_getD hm), ?_⟩, rfl⟩
  cases h : mine (sides.getD k []) sp with
  | nil => rw [h] at hp; cases hp
  | cons _ _ => rfl

theorem mem_eraseDups_of_mem (v : List Para) (l : List (List Para)) (h : v ∈ l) : v ∈ l.eraseDups := by
  have loop : ∀ (as bs : List (List Para)), v ∈ as ∨ v ∈ bs → v ∈ List.eraseDupsBy.loop (· == ·) as bs := by
    intro as
    induction as with
    | nil =>
      intro bs h
      rcases h with h | h
      · cases h
      · simpa [List.eraseDupsBy.loop] using h
    | cons a as ih =>
      intro bs h
      unfold List.eraseDupsBy.loop
      cases hany : bs.any (fun b => a == b) with
      | true =>
        refine ih bs ?_
        rcases h with h | h
        · rcases List.mem_cons.mp h with rfl | h
          · obtain ⟨b, hb, e⟩ := List.any_eq_true.mp hany
            exact Or.inr (by rw [eq_of_beq e]; exact hb)
          · exact Or.inl h
        · exact Or.inr h
      | false =>
        refine ih _ ?_
        rcases h with h | h
        · rcases List.mem_cons.mp h with rfl | h
          · exact Or.inr (by simp)
          · exact Or.inl h
        · exact Or.inr (List.mem_cons_of_mem _ h)
  exact loop l [] (Or.inl h)

theorem version_shown_or_offered (base : List Para) (sides : List Side) (order : List (Nat × Nat)) (sp : Span)
    (hsp : sp ∈ spansOf (replaced sides)) (v : List Para) (hv : v ∈ versions base sides sp) :
    v <:+: composed base sides order ∨ v ∈ offered base sides := by
  by_cases h : v = winner base sides sp
  · left
    rw [h]
    exact body_infix _ _ _ _ _ _ hsp
  · right
    refine List.mem_flatMap.mpr ⟨sp, hsp, ?_⟩
    unfold others
    apply mem_eraseDups_of_mem
    exact List.mem_filter.mpr ⟨hv, by simpa using h⟩

/-- 組合出來的內文與選項：每一邊寫進去的每一段都在其中。 -/
theorem composed_keeps (base : List Para) (sides : List Side) (order : List (Nat × Nat)) (g : Given base sides order)
    (k : Nat) (p : Piece) (hp : p ∈ sides.getD k []) (u : Para) (hu : u ∈ p.now) :
    u ∈ composed base sides order ∨ u ∈ (offered base sides).flatten := by
  have hk := lt_of_mem_getD hp
  have hside := getD_mem (sides := sides) hk
  have hs := spans_spec sides
  have finish : ∀ sp ∈ spansOf (replaced sides), p ∈ mine (sides.getD k []) sp →
      u ∈ composed base sides order ∨ u ∈ (offered base sides).flatten := by
    intro sp hsp hmine
    have huv : u ∈ sideOfSpan base (sides.getD k []) sp := mem_fill base sp.to u p hu _ _ hmine
    rcases version_shown_or_offered base sides order sp hsp _ (mem_versions hmine) with h | h
    · exact Or.inl (h.subset huv)
    · exact Or.inr (List.mem_flatten.mpr ⟨_, h, huv⟩)
  by_cases hlen : p.len = 0
  · cases hin : inside (spansOf (replaced sides)) p.frm with
    | true =>
      obtain ⟨sp, hsp, hd⟩ := List.any_eq_true.mp hin
      refine finish sp hsp (List.mem_filter.mpr ⟨hp, ?_⟩)
      simpa [hlen] using hd
    | false =>
      left
      have hle : p.frm ≤ base.length := by
        have := g.within _ hside p hp; omega
      refine ins_in_walk base _ _ _ 0 p.frm hs.1 (Nat.zero_le _) hle hin u ?_
      refine mem_foldl_addRun _ u _ [] (Or.inr ⟨(p.frm, k), ?_, ?_⟩)
      · exact List.mem_filter.mpr ⟨g.ordered k p hp hlen, by simp⟩
      · unfold insertedAt
        rw [hin]
        simp only [Bool.false_eq_true, if_false]
        have hmem : p ∈ (sides.getD k []).filter (fun q => q.len == 0 && q.frm == p.frm) :=
          List.mem_filter.mpr ⟨hp, by simp [hlen]⟩
        have hlast : ((sides.getD k []).filter (fun q => q.len == 0 && q.frm == p.frm)).getLast? = some p := by
          cases hl : ((sides.getD k []).filter (fun q => q.len == 0 && q.frm == p.frm)).getLast? with
          | none => rw [List.getLast?_eq_none_iff] at hl; rw [hl] at hmem; cases hmem
          | some q =>
            have hq := List.mem_of_getLast? hl
            obtain ⟨hq1, hq2⟩ := List.mem_filter.mp hq
            simp only [Bool.and_eq_true, beq_iff_eq] at hq2
            rw [g.oneInsert _ hside p hp q hq1 hlen hq2.1 hq2.2.symm]
        rw [hlast]
        exact hu
  · have hrep : p ∈ replaced sides := (mem_replaced sides p).mpr ⟨⟨_, hside, hp⟩, hlen⟩
    obtain ⟨sp, hsp, h1, h2⟩ := hs.2 p hrep
    refine finish sp hsp (List.mem_filter.mpr ⟨hp, ?_⟩)
    have : p.frm < sp.to := by omega
    simp [hlen, h1, this]

theorem mem_textOf (base : List Para) (sides : List Side) (k : Nat) (p : Piece) (hp : p ∈ sides.getD k []) (u : Para)
    (hu : u ∈ p.now) : textOf base (sides.getD k []) ∈ sides.map (textOf base) ∧ u ∈ textOf base (sides.getD k []) :=
  ⟨List.mem_map.mpr ⟨_, getD_mem (lt_of_mem_getD hp), rfl⟩, mem_fill base _ u p hu _ _ hp⟩

theorem whole_keeps (base : List Para) (sides : List Side) (t : List Para) (ht : t ∈ sides.map (textOf base)) (u : Para)
    (hu : u ∈ t) : u ∈ (whole base sides).merged ∨ ∃ v ∈ (whole base sides).offered, u ∈ v := by
  unfold whole
  cases h : sides.map (textOf base) with
  | nil => rw [h] at ht; cases ht
  | cons x xs =>
    rw [h] at ht
    rcases List.mem_cons.mp ht with rfl | ht
    · exact Or.inl (by simpa using hu)
    · exact Or.inr ⟨t, by simpa using ht, hu⟩

/-! ### 刪掉的段落又出現那一步 -/

/-- 那一步拿掉的段落一定放進給人選的版本：問之前在內文的每一段，問之後還在內文，或在這幾問的選項裡。 -/
theorem asked_keeps_every_paragraph (u : Para) : ∀ (asks : List Ask) (before after : List Para),
    askAll asks before = some after → u ∈ before → u ∈ after ∨ u ∈ (asks.map Ask.offer).flatten := by
  intro asks
  induction asks with
  | nil =>
    intro before after h hu
    simp only [askAll, Option.some.injEq] at h
    exact Or.inl (h ▸ hu)
  | cons a rest ih =>
    intro before after h hu
    simp only [askAll] at h
    split at h
    · simp only [List.map_cons, List.flatten_cons, List.mem_append]
      have keep : ∀ l : List Para, u ∈ l → askAll rest l = some after →
          u ∈ after ∨ u ∈ a.offer ∨ u ∈ (rest.map Ask.offer).flatten := fun l hl hr =>
        (ih l after hr hl).imp id Or.inr
      cases ht : a.takeOut with
      | false => rw [ht] at h; exact keep before hu h
      | true =>
        rw [ht] at h
        simp only [if_true] at h
        by_cases hk : u = a.key
        · exact Or.inr (Or.inl (by simp [Ask.offer, ht, hk]))
        · exact keep _ ((List.mem_erase_of_ne hk).mpr hu) h
    · cases h

/-- 那一步只拿掉、不加：每一段出現的次數不會變多。 -/
theorem asked_adds_nothing (u : Para) : ∀ (asks : List Ask) (before after : List Para),
    askAll asks before = some after → after.count u ≤ before.count u := by
  intro asks
  induction asks with
  | nil =>
    intro before after h
    simp only [askAll, Option.some.injEq] at h
    exact h ▸ Nat.le_refl _
  | cons a rest ih =>
    intro before after h
    simp only [askAll] at h
    split at h
    · cases ht : a.takeOut with
      | false => rw [ht] at h; exact ih before after h
      | true =>
        rw [ht] at h
        simp only [if_true] at h
        exact Nat.le_trans (ih _ after h) (List.erase_sublist.count_le u)
    · cases h

/-- 走過那一步的答案不會說「已合併」。 -/
theorem asked_is_never_clean (base : List Para) (sides : List Side) (order : List (Nat × Nat)) (asks : List Ask)
    (reject : Bool) (a : Answer) (h : merge base sides order asks reject = some a) (hasks : asks ≠ []) : a.clean = false := by
  unfold merge at h
  simp only at h
  split at h
  · cases h
  · split at h
    · cases h; rfl
    · split at h
      · cases h; rfl
      · cases h
        cases asks with
        | nil => exact absurd rfl hasks
        | cons x xs => simp

/-- 那一步真的走得到，而且改了答案（#3732 的審查找到的形狀）：底稿 `甲`、`乙`，一邊刪掉 `乙`（優先），另一邊刪掉它、
在最前面寫 `新乙`。沒有那一步是兩段都在內文、說「已合併」；有那一步是 `新乙` 不在內文、列給人選。 -/
theorem asked_step_is_reached :
    merge ["甲", "乙"] [[⟨1, 1, []⟩], [⟨0, 0, ["新乙"]⟩, ⟨1, 1, []⟩]] [(0, 1)] [] false
        = some ⟨["新乙", "甲"], true, []⟩ ∧
      merge ["甲", "乙"] [[⟨1, 1, []⟩], [⟨0, 0, ["新乙"]⟩, ⟨1, 1, []⟩]] [(0, 1)] [⟨"新乙", true⟩] false
        = some ⟨["甲"], false, [["新乙"]]⟩ := by
  decide

/-- **④**（也是 ③ 的一半）：任何答案（合好、要問、整篇要問），每一邊寫進去的每一段，不在內文就在給人選的版本裡。 -/
theorem written_is_shown_or_offered (base : List Para) (sides : List Side) (order : List (Nat × Nat)) (asks : List Ask)
    (reject : Bool) (a : Answer) (h : merge base sides order asks reject = some a) (g : Given base sides order)
    (k : Nat) (p : Piece) (hp : p ∈ sides.getD k []) (u : Para) (hu : u ∈ p.now) :
    u ∈ a.merged ∨ ∃ v ∈ a.offered, u ∈ v := by
  unfold merge at h
  simp only at h
  have t := mem_textOf base sides k p hp u hu
  split at h
  · cases h
  · split at h
    · cases h
      exact whole_keeps base sides _ t.1 u t.2
    · rename_i out hask
      split at h
      · cases h
        exact whole_keeps base sides _ t.1 u t.2
      · cases h
        simp only
        rcases composed_keeps base sides order g k p hp u hu with c | c
        · rcases asked_keeps_every_paragraph u asks _ _ hask c with d | d
          · exact Or.inl d
          · obtain ⟨v, hv, huv⟩ := List.mem_flatten.mp d
            exact Or.inr ⟨v, List.mem_append_right _ hv, huv⟩
        · obtain ⟨v, hv, huv⟩ := List.mem_flatten.mp c
          exact Or.inr ⟨v, List.mem_append_left _ hv, huv⟩

theorem clean_is_composed (base : List Para) (sides : List Side) (order : List (Nat × Nat)) (asks : List Ask) (reject : Bool)
    (a : Answer) (h : merge base sides order asks reject = some a) (hc : a.clean = true) :
    a.merged = composed base sides order ∧ a.offered = [] ∧ offered base sides = [] := by
  have hasks : asks = [] := by
    cases asks with
    | nil => rfl
    | cons x xs =>
      rw [asked_is_never_clean base sides order _ reject a h (by simp)] at hc
      cases hc
  subst hasks
  unfold merge at h
  simp only [askAll, List.map_nil, List.append_nil] at h
  split at h
  · cases h
  · split at h
    · cases h; simp [whole] at hc
    · cases h
      have : offered base sides = [] := by simpa using hc
      exact ⟨rfl, this, this⟩

/-- **③**：說「已合併」時，每一邊寫進去的每一段都在內文裡。 -/
theorem clean_shows_all_written (base : List Para) (sides : List Side) (order : List (Nat × Nat)) (asks : List Ask)
    (reject : Bool) (a : Answer) (h : merge base sides order asks reject = some a) (hc : a.clean = true)
    (g : Given base sides order) (k : Nat) (p : Piece) (hp : p ∈ sides.getD k []) (u : Para) (hu : u ∈ p.now) :
    u ∈ a.merged := by
  rcases written_is_shown_or_offered base sides order asks reject a h g k p hp u hu with c | ⟨v, hv, _⟩
  · exact c
  · rw [(clean_is_composed base sides order asks reject a h hc).2.1] at hv; cases hv

/-- **③**：說「已合併」時，每一塊被改過的底稿，每個在裡面改過（或刪掉、插過）的那一邊，它那塊的樣子整串原樣在內文裡。 -/
theorem clean_follows_every_side (base : List Para) (sides : List Side) (order : List (Nat × Nat)) (asks : List Ask)
    (reject : Bool) (a : Answer) (h : merge base sides order asks reject = some a) (hc : a.clean = true)
    (sp : Span) (hsp : sp ∈ spansOf (replaced sides)) (k : Nat) (hk : k ∈ participants sides sp) :
    sideOfSpan base (sides.getD k []) sp <:+: a.merged := by
  obtain ⟨hm, _, ho⟩ := clean_is_composed base sides order asks reject a h hc
  rw [hm]
  have hv : sideOfSpan base (sides.getD k []) sp ∈ versions base sides sp := List.mem_map.mpr ⟨k, hk, rfl⟩
  rcases version_shown_or_offered base sides order sp hsp _ hv with c | c
  · exact c
  · rw [ho] at c; cases c

/-- **③**：換掉或刪掉底稿的每一個小段，都整段落在某一塊裡，而那一邊是那一塊的參與者（所以上一條管得到它）。 -/
theorem every_replacement_is_answered (sides : List Side) (k : Nat) (p : Piece)
    (hp : p ∈ sides.getD k []) (hlen : p.len ≠ 0) :
    ∃ sp ∈ spansOf (replaced sides), sp.frm ≤ p.frm ∧ p.frm + p.len ≤ sp.to ∧ k ∈ participants sides sp := by
  have hk := lt_of_mem_getD hp
  have hrep : p ∈ replaced sides := (mem_replaced sides p).mpr ⟨⟨_, getD_mem hk, hp⟩, hlen⟩
  obtain ⟨sp, hsp, h1, h2⟩ := (spans_spec sides).2 p hrep
  refine ⟨sp, hsp, h1, h2, List.mem_filter.mpr ⟨List.mem_range.mpr hk, ?_⟩⟩
  have hm : p ∈ mine (sides.getD k []) sp := by
    refine List.mem_filter.mpr ⟨hp, ?_⟩
    have : p.frm < sp.to := by omega
    simp [hlen, h1, this]
  cases h : mine (sides.getD k []) sp with
  | nil => rw [h] at hm; cases hm
  | cons _ _ => rfl

/-! ## ⑤ 沒有一段比各邊寫的次數多 -/

theorem base_mem_fill (base : List Para) (to : Nat) (u : Para) : ∀ (ps : List Piece) (i : Nat),
    u ∈ fill base to i ps → u ∈ base ∨ ∃ p ∈ ps, u ∈ p.now := by
  intro ps
  induction ps with
  | nil => intro i h; exact Or.inl (List.mem_of_mem_drop (List.mem_of_mem_take h))
  | cons q qs ih =>
    intro i h
    simp only [fill, List.mem_append] at h
    rcases h with (h | h) | h
    · exact Or.inl (List.mem_of_mem_drop (List.mem_of_mem_take h))
    · exact Or.inr ⟨q, by simp, h⟩
    · rcases ih _ h with h | ⟨p, hp, hu⟩
      · exact Or.inl h
      · exact Or.inr ⟨p, List.mem_cons_of_mem _ hp, hu⟩

/-- 某一段「有人寫過」：底稿裡有，或某一邊整篇裡有。 -/
def Written (base : List Para) (sides : List Side) (u : Para) : Prop := u ∈ base ∨ ∃ t ∈ sides.map (textOf base), u ∈ t

theorem written_of_piece (base : List Para) (sides : List Side) (s : Side) (hs : s ∈ sides) (p : Piece) (hp : p ∈ s)
    (u : Para) (hu : u ∈ p.now) : Written base sides u :=
  Or.inr ⟨textOf base s, List.mem_map.mpr ⟨s, hs, rfl⟩, mem_fill base _ u p hu _ _ hp⟩

theorem written_of_version (base : List Para) (sides : List Side) (sp : Span) (u : Para) (hu : u ∈ winner base sides sp) :
    Written base sides u := by
  unfold winner at hu
  cases h : versions base sides sp with
  | nil => rw [h] at hu; cases hu
  | cons v vs =>
    rw [h] at hu
    have hv : v ∈ versions base sides sp := by rw [h]; simp
    obtain ⟨k, hk, rfl⟩ := List.mem_map.mp hv
    have hklt : k < sides.length := List.mem_range.mp (List.mem_filter.mp hk).1
    rcases base_mem_fill base _ u _ _ hu with c | ⟨p, hp, hpu⟩
    · exact Or.inl c
    · exact written_of_piece base sides _ (getD_mem hklt) p (List.mem_filter.mp hp).1 u hpu

theorem written_of_insertedAt (base : List Para) (sides : List Side) (spans : List Span) (k j : Nat) (u : Para)
    (hu : u ∈ insertedAt spans (sides.getD k []) j) : Written base sides u := by
  unfold insertedAt at hu
  split at hu
  · cases hu
  · cases hl : ((sides.getD k []).filter (fun q => q.len == 0 && q.frm == j)).getLast? with
    | none => rw [hl] at hu; cases hu
    | some p =>
      rw [hl] at hu
      have hp := (List.mem_filter.mp (List.mem_of_getLast? hl)).1
      exact written_of_piece base sides _ (getD_mem (lt_of_mem_getD hp)) p hp u hu

theorem mem_addFrom_sub (here : List Para) (u : Para) : ∀ (run seen : List Para), u ∈ addFrom here seen run → u ∈ run := by
  intro run
  induction run with
  | nil => intro seen h; cases h
  | cons x xs ih =>
    intro seen h
    simp only [addFrom, List.mem_append] at h
    rcases h with h | h
    · split at h
      · rw [List.mem_singleton] at h; subst h; simp
      · cases h
    · exact List.mem_cons_of_mem _ (ih _ h)

theorem written_of_insertions (base : List Para) (sides : List Side) (spans : List Span) (order : List (Nat × Nat))
    (j : Nat) (u : Para) (hu : u ∈ insertions spans sides order j) : Written base sides u := by
  unfold insertions at hu
  generalize order.filter (fun r => r.1 == j) = runs at hu
  suffices ∀ (here : List Para), (∀ x ∈ here, Written base sides x) →
      ∀ x ∈ runs.foldl (fun h r => addRun h (insertedAt spans (sides.getD r.2 []) j)) here, Written base sides x from
    this [] (by simp) u hu
  clear hu
  induction runs with
  | nil => intro here h x hx; exact h x hx
  | cons r rs ih =>
    intro here h x hx
    refine ih _ ?_ x hx
    intro y hy
    rcases List.mem_append.mp hy with hy | hy
    · exact h y hy
    · exact written_of_insertedAt base sides spans _ _ y (mem_addFrom_sub _ _ _ _ hy)

theorem written_of_walk (base : List Para) (sides : List Side) (ins : Nat → List Para) (body : Span → List Para)
    (hins : ∀ j, ∀ u ∈ ins j, Written base sides u) (hbody : ∀ sp, ∀ u ∈ body sp, Written base sides u) :
    ∀ (spans : List Span) (i : Nat), ∀ u ∈ walk base ins body i spans, Written base sides u := by
  have hplain : ∀ i k, ∀ u ∈ plain base ins i k, Written base sides u := by
    intro i k u hu
    obtain ⟨j, _, hj⟩ := List.mem_flatMap.mp hu
    rcases List.mem_append.mp hj with h | h
    · exact hins j u h
    · refine Or.inl (List.mem_of_getElem? (i := j) ?_)
      simpa using h
  intro spans
  induction spans with
  | nil => intro i u hu; exact hplain _ _ u hu
  | cons sp rest ih =>
    intro i u hu
    simp only [walk, List.mem_append] at hu
    rcases hu with ((h | h) | h) | h
    · exact hplain _ _ u h
    · exact hins _ u h
    · exact hbody _ u h
    · exact ih _ u h

/-- **⑤**：答案裡的每一段，出現次數不超過底稿或某一邊整篇裡它的次數。靠的是出口檢查（`heldMoreThanByAny`），不是靠組合本身。 -/
theorem shown_no_more_than_written (base : List Para) (sides : List Side) (order : List (Nat × Nat)) (asks : List Ask)
    (reject : Bool) (a : Answer) (h : merge base sides order asks reject = some a) (u : Para) (hu : u ∈ a.merged) :
    ∃ input ∈ base :: sides.map (textOf base), a.merged.count u ≤ input.count u := by
  have wholeCase : ∃ input ∈ base :: sides.map (textOf base), (whole base sides).merged.count u ≤ input.count u := by
    refine ⟨(whole base sides).merged, ?_, Nat.le_refl _⟩
    unfold whole
    cases sides.map (textOf base) <;> simp
  unfold merge at h
  simp only at h
  split at h
  · cases h
  · rename_i hheld
    split at h
    · cases h; exact wholeCase
    · rename_i out hask
      split at h
      · cases h; exact wholeCase
      · cases h
        simp only at hu ⊢
        have fewer := asked_adds_nothing u asks _ _ hask
        have shown : u ∈ composed base sides order :=
          List.count_pos_iff.mp (Nat.lt_of_lt_of_le (List.count_pos_iff.mpr hu) fewer)
        by_cases h1 : 1 < (composed base sides order).count u
        · have : ∃ input ∈ base :: sides.map (textOf base), (composed base sides order).count u ≤ input.count u := by
            apply Classical.byContradiction
            intro hn
            apply hheld
            refine List.any_eq_true.mpr ⟨u, shown, ?_⟩
            simp only [Bool.and_eq_true, decide_eq_true_eq, List.all_eq_true]
            refine ⟨h1, fun input hi => ?_⟩
            apply Nat.lt_of_not_le
            intro hle
            exact hn ⟨input, hi, hle⟩
          obtain ⟨input, hi, hle⟩ := this
          exact ⟨input, hi, Nat.le_trans fewer hle⟩
        · have w : Written base sides u :=
            written_of_walk base sides _ _ (fun j u hu => written_of_insertions base sides _ order j u hu)
              (fun sp u hu => written_of_version base sides sp u hu) _ 0 u shown
          have one : out.count u ≤ 1 := Nat.le_trans fewer (Nat.le_of_not_lt h1)
          rcases w with w | ⟨t, ht, w⟩
          · exact ⟨base, by simp, Nat.le_trans one (List.count_pos_iff.mpr w)⟩
          · exact ⟨t, List.mem_cons_of_mem _ ht, Nat.le_trans one (List.count_pos_iff.mpr w)⟩

end Onden.ParagraphMerge
