import Onden.ParagraphMoves
import Onden.PairingProofs

/-!
搬動段落的性質（模型在 `ParagraphMoves.lean`）。
-/
namespace Onden.ParagraphMerge

/-! ## 讀一邊：每一段剛好在一個地方 -/

theorem close_count (bs ss : List Nat) (x : Nat) :
    ((close bs ss).1.map Prod.fst).count x + ((close bs ss).2.flatMap Rest.side).count x = ss.count x ∧
    ((close bs ss).1.map Prod.snd).count x + ((close bs ss).2.flatMap Rest.inBase).count x = bs.count x := by
  unfold close
  split
  · rename_i h
    simp [List.map_fst_zip (l₁ := ss) (l₂ := bs) (by omega), List.map_snd_zip (l₁ := ss) (l₂ := bs) (by omega)]
  · simp

theorem count_split (l : List Nat) (i b x : Nat) (h : i ≤ b) (hb : b < l.length) :
    (l.drop i).count x = ((l.drop i).take (b - i)).count x + [l.getD b 0].count x + (l.drop (b + 1)).count x := by
  have e : l.drop i = (l.drop i).take (b - i) ++ l.getD b 0 :: l.drop (b + 1) := by
    conv => lhs; rw [← List.take_append_drop (b - i) (l.drop i)]
    rw [List.drop_drop, show i + (b - i) = b by omega, List.drop_eq_getElem_cons hb]
    simp [List.getD_eq_getElem?_getD, List.getElem?_eq_getElem hb]
  conv => lhs; rw [e]
  rw [List.count_append, ← List.singleton_append, List.count_append, Nat.add_assoc]

theorem walkPairs_count (kB kS : List Nat) (x : Nat) : ∀ (pairs : List (Nat × Nat)) (i j : Nat),
    ((walkPairs kB kS i j pairs).1.map Prod.fst).count x + ((walkPairs kB kS i j pairs).2.flatMap Rest.side).count x
      = (kS.drop j).count x ∧
    ((walkPairs kB kS i j pairs).1.map Prod.snd).count x + ((walkPairs kB kS i j pairs).2.flatMap Rest.inBase).count x
      = (kB.drop i).count x := by
  intro pairs
  induction pairs with
  | nil => intro i j; exact close_count _ _ x
  | cons p more ih =>
    intro i j
    obtain ⟨bi, sj⟩ := p
    unfold walkPairs
    split
    · rename_i h
      obtain ⟨hi, hj, hbi, hsj⟩ := h
      have g := close_count ((kB.drop i).take (bi - i)) ((kS.drop j).take (sj - j)) x
      have t := ih (bi + 1) (sj + 1)
      have es := count_split kS j sj x hj hsj
      have eb := count_split kB i bi x hi hbi
      simp only [List.map_append, List.map_cons, List.flatMap_append, List.count_append]
      rw [← List.singleton_append (x := kS.getD sj 0), ← List.singleton_append (x := kB.getD bi 0),
        List.count_append, List.count_append]
      omega
    · exact ih i j

theorem tidy_spec (n s : Nat) : ∀ moves : List (Nat × Nat),
    ((tidyMoves n s moves).map Prod.fst).Nodup ∧ ((tidyMoves n s moves).map Prod.snd).Nodup ∧
    (∀ i ∈ (tidyMoves n s moves).map Prod.fst, i < n) ∧ (∀ j ∈ (tidyMoves n s moves).map Prod.snd, j < s) := by
  intro moves
  induction moves with
  | nil => simp [tidyMoves]
  | cons p more ih =>
    obtain ⟨i, j⟩ := p
    unfold tidyMoves
    dsimp only
    split
    · rename_i h
      obtain ⟨h1, h2, h3, h4⟩ := h
      refine ⟨?_, ?_, ?_, ?_⟩
      · rw [List.map_cons]; exact List.nodup_cons.2 ⟨h3, ih.1⟩
      · rw [List.map_cons]; exact List.nodup_cons.2 ⟨h4, ih.2.1⟩
      · intro a ha
        rw [List.map_cons, List.mem_cons] at ha
        rcases ha with rfl | ha
        · exact h1
        · exact ih.2.2.1 a ha
      · intro a ha
        rw [List.map_cons, List.mem_cons] at ha
        rcases ha with rfl | ha
        · exact h2
        · exact ih.2.2.2 a ha
    · exact ih

theorem count_once (l : List Nat) (nd : l.Nodup) (x : Nat) (h : x ∈ l) : l.count x = 1 := by
  induction l with
  | nil => cases h
  | cons a as ih =>
    rw [List.nodup_cons] at nd
    rcases List.mem_cons.1 h with rfl | h
    · simp [List.count_eq_zero.2 nd.1]
    · have : a ≠ x := fun c => nd.1 (c ▸ h)
      simp [this, ih nd.2 h]

theorem baseAt_of_mem : ∀ (l : List (Nat × Nat)), (l.map Prod.fst).Nodup → ∀ j i, (j, i) ∈ l → baseAt l j = some i := by
  intro l
  induction l with
  | nil => intro _ _ _ h; cases h
  | cons a as ih =>
    intro nd j i h
    rw [List.map_cons, List.nodup_cons] at nd
    rcases List.mem_cons.1 h with rfl | h
    · simp [baseAt]
    · have ne : a.1 ≠ j := fun c => nd.1 (c ▸ List.mem_map_of_mem (f := Prod.fst) h)
      have := ih nd.2 j i h
      unfold baseAt at this ⊢
      rw [List.find?_cons_of_neg (by simpa using ne)]
      exact this

/-- 拿掉的加上剩下的，剛好是全部。 -/
theorem count_moved_and_kept (n : Nat) (m : List Nat) (hm : m.Nodup) (hlt : ∀ i ∈ m, i < n) (x : Nat) :
    m.count x + ((List.range n).filter fun i => decide (i ∉ m)).count x = (List.range n).count x := by
  by_cases h : x ∈ m
  · have h0 : ((List.range n).filter fun i => decide (i ∉ m)).count x = 0 :=
      List.count_eq_zero.2 (by simp [h])
    have h1 : m.count x = 1 := count_once m hm x h
    have h2 : (List.range n).count x = 1 := count_once _ List.nodup_range x (List.mem_range.2 (hlt x h))
    omega
  · rw [List.count_eq_zero.2 h, List.count_filter (by simp [h]), Nat.zero_add]

/-- 讀完一邊：這一邊的每一段、底稿的每一段，都剛好在「配上的」或「沒配到的那一塊」裡出現一次。猜什麼都一樣。 -/
theorem read_side_places_every_paragraph (n s : Nat) (moves pairs : List (Nat × Nat)) :
    let r := readSide n s moves pairs
    (r.baseOf.map Prod.fst ++ r.rest.flatMap Rest.side).Perm (List.range s) ∧
    (r.baseOf.map Prod.snd ++ r.rest.flatMap Rest.inBase).Perm (List.range n) := by
  intro r
  have t := tidy_spec n s moves
  refine ⟨List.perm_iff_count.2 fun x => ?_, List.perm_iff_count.2 fun x => ?_⟩
  · have w := (walkPairs_count ((List.range n).filter fun i => decide (i ∉ (tidyMoves n s moves).map Prod.fst))
      ((List.range s).filter fun j => decide (j ∉ (tidyMoves n s moves).map Prod.snd)) x pairs 0 0).1
    have k := count_moved_and_kept s _ t.2.1 t.2.2.2 x
    simp only [List.drop_zero] at w
    have e : ((tidyMoves n s moves).map fun p => (p.2, p.1)).map Prod.fst = (tidyMoves n s moves).map Prod.snd := by
      rw [List.map_map]; rfl
    simp only [r, readSide, List.map_append, List.count_append, e]
    omega
  · have w := (walkPairs_count ((List.range n).filter fun i => decide (i ∉ (tidyMoves n s moves).map Prod.fst))
      ((List.range s).filter fun j => decide (j ∉ (tidyMoves n s moves).map Prod.snd)) x pairs 0 0).2
    have k := count_moved_and_kept n _ t.1 t.2.2.1 x
    simp only [List.drop_zero] at w
    have e : ((tidyMoves n s moves).map fun p => (p.2, p.1)).map Prod.snd = (tidyMoves n s moves).map Prod.fst := by
      rw [List.map_map]; rfl
    simp only [r, readSide, List.map_append, List.count_append, e]
    omega

/-- 讀一邊給的每一個搬移都是底稿的段落，也在那一邊的順序裡：排順序要的前提。 -/
theorem read_side_moved_in_sequence (n s : Nat) (moves pairs : List (Nat × Nat)) :
    ∀ i ∈ (readSide n s moves pairs).moved, i < n ∧ i ∈ (readSide n s moves pairs).sequence := by
  intro i hi
  have t := tidy_spec n s moves
  refine ⟨t.2.2.1 i hi, ?_⟩
  obtain ⟨p, hp, e⟩ := List.mem_map.1 hi
  have hj : p.2 < s := t.2.2.2 p.2 (List.mem_map_of_mem hp)
  have rd := (read_side_places_every_paragraph n s moves pairs).1
  have nd : ((readSide n s moves pairs).baseOf.map Prod.fst).Nodup :=
    (List.pairwise_append.1 (rd.nodup_iff.2 List.nodup_range)).1
  have mem : (p.2, p.1) ∈ (readSide n s moves pairs).baseOf :=
    List.mem_append_left _ (List.mem_map.2 ⟨p, hp, rfl⟩)
  have found : baseAt (readSide n s moves pairs).baseOf p.2 = some i := by
    rw [← e]; exact baseAt_of_mem _ nd _ _ mem
  refine List.mem_flatMap.2 ⟨p.2, List.mem_range.2 hj, List.mem_append_right _ ?_⟩
  have : baseAt (tidyMoves n s moves |>.map (fun p => (p.2, p.1)) |> fun m => m ++
      (walkPairs ((List.range n).filter fun i => decide (i ∉ (tidyMoves n s moves).map Prod.fst))
        ((List.range s).filter fun j => decide (j ∉ (tidyMoves n s moves).map Prod.snd)) 0 0 pairs).1) p.2 = some i := found
  rw [this]; simp

/-! ## 照新順序重排：一段不多、一段不少 -/

/-- 掛在各個位置的段落照 `keys` 接起來：位置不重複、每一筆的位置都在裡面，就剛好是全部。 -/
theorem count_grouped (x : Nat) : ∀ (keys : List (Option Nat)) (entries : List (Option Nat × List Nat)), keys.Nodup →
    (∀ e ∈ entries, e.1 ∈ keys) →
    (keys.flatMap fun k => (entries.filter fun e => e.1 == k).flatMap Prod.snd).count x = (entries.flatMap Prod.snd).count x := by
  intro keys
  induction keys with
  | nil =>
    intro entries _ h
    cases entries with
    | nil => rfl
    | cons e es => exact absurd (h e (List.mem_cons_self ..)) (by simp)
  | cons k ks ih =>
    intro entries nd h
    rw [List.nodup_cons] at nd
    have split : ∀ es : List (Option Nat × List Nat), (es.flatMap Prod.snd).count x
        = ((es.filter fun e => e.1 == k).flatMap Prod.snd).count x + ((es.filter fun e => e.1 != k).flatMap Prod.snd).count x := by
      intro es
      induction es with
      | nil => rfl
      | cons e es ie =>
        by_cases he : e.1 = k
        · simp [he, ie]; omega
        · simp [he, ie]; omega
    have rest : ks.flatMap (fun k' => (entries.filter fun e => e.1 == k').flatMap Prod.snd)
        = ks.flatMap (fun k' => ((entries.filter fun e => e.1 != k).filter fun e => e.1 == k').flatMap Prod.snd) := by
      have : ∀ k' ∈ ks, (entries.filter fun e => e.1 == k') = ((entries.filter fun e => e.1 != k).filter fun e => e.1 == k') := by
        intro k' hk'
        rw [List.filter_filter]
        refine List.filter_congr fun e _ => ?_
        by_cases he : e.1 = k'
        · have : k' ≠ k := fun c => nd.1 (c ▸ hk')
          simp [he, this]
        · simp [he]
      clear ih h
      induction ks with
      | nil => rfl
      | cons a as iha =>
        rw [List.flatMap_cons, List.flatMap_cons, ← this a (List.mem_cons_self ..)]
        rw [iha ⟨fun c => nd.1 (List.mem_cons_of_mem _ c), (List.nodup_cons.1 nd.2).2⟩
          (fun k' hk' => this k' (List.mem_cons_of_mem _ hk'))]
    rw [List.flatMap_cons, List.count_append, split entries, rest,
      ih (entries.filter fun e => e.1 != k) nd.2 (by
        intro e he
        rw [List.mem_filter] at he
        have := h e he.1
        rw [List.mem_cons] at this
        rcases this with c | c
        · simp [c] at he
        · exact c)]

/-- 位置是最前面，或 `keys` 裡的某段底稿。 -/
def KeyIn (keys : List Nat) (k : Option Nat) : Prop := ∀ i, k = some i → i ∈ keys

theorem baseAt_mem {baseOf : List (Nat × Nat)} {j i : Nat} (h : baseAt baseOf j = some i) : i ∈ baseOf.map Prod.snd := by
  unfold baseAt at h
  cases hf : baseOf.find? (fun p => p.1 == j) with
  | none => rw [hf] at h; cases h
  | some p =>
    rw [hf] at h
    simp at h
    exact h ▸ List.mem_map_of_mem (List.mem_of_find?_eq_some hf)

theorem added_spec (L : Layout) (s : Nat) (order : List Nat) (others : Nat → Bool) (run : List Nat) (x : Nat) :
    (((added L s order others run).flatMap Prod.snd).count x = run.count x) ∧
    (∀ e ∈ added L s order others run, KeyIn (L.r.baseOf.map Prod.snd) e.1) := by
  cases run with
  | nil => simp [added]
  | cons first more =>
    have back : ∀ i ∈ ((List.range first).filterMap (baseAt L.r.baseOf)).reverse, i ∈ L.r.baseOf.map Prod.snd := by
      intro i hi
      rw [List.mem_reverse, List.mem_filterMap] at hi
      obtain ⟨j, _, hj⟩ := hi
      exact baseAt_mem hj
    have headKey : KeyIn (L.r.baseOf.map Prod.snd) ((List.range first).filterMap (baseAt L.r.baseOf)).reverse.head? :=
      fun i hi => back i (List.mem_of_mem_head? hi)
    have findKey : ∀ p : Nat → Bool, KeyIn (L.r.baseOf.map Prod.snd)
        (((List.range first).filterMap (baseAt L.r.baseOf)).reverse.find? p) :=
      fun p i hi => back i (List.mem_of_find?_eq_some hi)
    have ite : ∀ (c : Bool) (p : Nat → Bool), KeyIn (L.r.baseOf.map Prod.snd)
        (if c = true then ((List.range first).filterMap (baseAt L.r.baseOf)).reverse.head?
          else ((List.range first).filterMap (baseAt L.r.baseOf)).reverse.find? p) := by
      intro c p; split
      · exact headKey
      · exact findKey p
    unfold added
    dsimp only
    generalize cheapest _ = went
    cases went with
    | none =>
      simp only [Option.map_none, Option.elim_none, List.nil_append, List.isEmpty_cons, Bool.false_eq_true, if_false]
      refine ⟨by simp, fun e he => ?_⟩
      rw [List.mem_singleton] at he
      subst he
      exact ite _ _
    | some sec =>
      simp only [Option.map_some, Option.elim_some]
      have whole : ∀ q : Nat → Bool, (first :: more).takeWhile q ++ (first :: more).drop ((first :: more).takeWhile q).length
          = first :: more := by
        intro q
        have key : ∀ l : List Nat, l.takeWhile q ++ l.drop (l.takeWhile q).length = l := by
          intro l
          induction l with
          | nil => rfl
          | cons a as ih =>
            by_cases c : q a = true
            · simp [c, ih]
            · simp [c]
        exact key _
      constructor
      · conv => rhs; rw [← whole (fun j => !(decide (0 < L.level j) && decide (L.level j ≤ sec.level)))]
        split
        · rename_i h
          rw [List.isEmpty_iff] at h
          rw [h]; simp
        · simp [List.count_append]
      · intro e he
        rw [List.mem_append] at he
        rcases he with he | he
        · rw [List.mem_singleton] at he; subst he; exact headKey
        · split at he
          · cases he
          · rw [List.mem_singleton] at he; subst he; exact ite _ _

theorem placeRest_spec (L : Layout) (s : Nat) (order : List Nat) (others : Nat → Bool) (x : Rest)
    (es : List (Option Nat × List Nat)) (h : placeRest L s order others x = some es) (y : Nat) :
    (es.flatMap Prod.snd).count y = x.side.count y ∧
    (∀ e ∈ es, KeyIn (L.r.baseOf.map Prod.snd ++ x.inBase) e.1) := by
  unfold placeRest at h
  split at h
  · rename_i hb
    cases h
    refine ⟨(added_spec L s order others x.side y).1, fun e he i hi => ?_⟩
    exact List.mem_append_left _ ((added_spec L s order others x.side y).2 e he i hi)
  · rename_i first more hb
    split at h
    · cases h
    · split at h
      · cases h
      · cases h
        refine ⟨by simp, fun e he i hi => ?_⟩
        rw [List.mem_singleton] at he; subst he
        cases hi
        exact List.mem_append_right _ (hb ▸ List.mem_cons_self ..)

theorem allSome_rest (L : Layout) (s : Nat) (order : List Nat) (others : Nat → Bool) (y : Nat) :
    ∀ (rest : List Rest) (es : List (List (Option Nat × List Nat))),
      allSome (rest.map (placeRest L s order others)) = some es →
      (es.flatten.flatMap Prod.snd).count y = (rest.flatMap Rest.side).count y ∧
      (∀ e ∈ es.flatten, KeyIn (L.r.baseOf.map Prod.snd ++ rest.flatMap Rest.inBase) e.1) := by
  intro rest
  induction rest with
  | nil => intro es h; cases h; simp
  | cons x more ih =>
    intro es h
    rw [List.map_cons] at h
    cases hx : placeRest L s order others x with
    | none => rw [hx] at h; cases h
    | some a =>
      rw [hx] at h
      unfold allSome at h
      cases hm : allSome (more.map (placeRest L s order others)) with
      | none => rw [hm] at h; cases h
      | some b =>
        rw [hm] at h
        cases h
        have p := placeRest_spec L s order others x a hx y
        have q := ih b hm
        refine ⟨by simp only [List.flatten_cons, List.flatMap_append, List.flatMap_cons, List.count_append, p.1, q.1], ?_⟩
        intro e he i hi
        rw [List.flatten_cons, List.mem_append] at he
        rcases he with he | he
        · have := p.2 e he i hi
          rw [List.mem_append] at this
          rw [List.mem_append, List.flatMap_cons, List.mem_append]
          rcases this with c | c
          · exact .inl c
          · exact .inr (.inl c)
        · have := q.2 e he i hi
          rw [List.mem_append] at this
          rw [List.mem_append, List.flatMap_cons, List.mem_append]
          rcases this with c | c
          · exact .inl c
          · exact .inr (.inr c)

theorem nodup_keys (order : List Nat) (h : order.Nodup) : (none :: order.map some).Nodup := by
  refine List.nodup_cons.2 ⟨by simp, ?_⟩
  unfold List.Nodup
  rw [List.pairwise_map]
  exact h.imp fun c e => c (Option.some.inj e)

theorem flatMap_singletons (l : List (Nat × Nat)) :
    (l.map fun p => (some p.2, [p.1])).flatMap Prod.snd = l.map Prod.fst := by
  induction l with
  | nil => rfl
  | cons a as ih => simp [ih]

/-- **重排一邊，字不多不少**：排得出來的話，排出來的剛好是這一邊原本的每一段各一次。`Read` 是讀一邊的結果，順序是底稿的一個排列。 -/
theorem laid_out_rearranges (L : Layout) (n s : Nat) (moves pairs : List (Nat × Nat)) (movedBy order out : List Nat)
    (hr : L.r.baseOf = (readSide n s moves pairs).baseOf ∧ L.r.rest = (readSide n s moves pairs).rest)
    (ho : order.Perm (List.range n)) (h : laidOut L s movedBy order = some out) : out.Perm (List.range s) := by
  have rd := read_side_places_every_paragraph n s moves pairs
  unfold laidOut at h
  dsimp only at h
  split at h
  · cases h
  · rw [Option.map_eq_some_iff] at h
    obtain ⟨es, hes, rfl⟩ := h
    refine List.perm_iff_count.2 fun y => ?_
    have inOrder : ∀ i, i ∈ L.r.baseOf.map Prod.snd ++ L.r.rest.flatMap Rest.inBase → i ∈ order := by
      intro i hi
      rw [hr.1, hr.2] at hi
      exact ho.mem_iff.2 (rd.2.mem_iff.1 hi)
    have a := allSome_rest L s order _ y L.r.rest es hes
    unfold gather
    rw [count_grouped y _ _ (nodup_keys order (ho.nodup_iff.2 List.nodup_range))]
    · rw [List.flatMap_append, List.count_append, flatMap_singletons, a.1, ← List.count_append, hr.1, hr.2]
      exact rd.1.count_eq y
    · intro e he
      rw [List.mem_cons, List.mem_map]
      rcases e with ⟨k, v⟩
      cases k with
      | none => exact .inl rfl
      | some i =>
        refine .inr ⟨i, inOrder i ?_, rfl⟩
        rw [List.mem_append] at he
        rcases he with he | he
        · rw [List.mem_map] at he
          obtain ⟨p, hp, c⟩ := he
          have : p.2 = i := Option.some.inj (congrArg Prod.fst c)
          exact List.mem_append_left _ (this ▸ List.mem_map_of_mem hp)
        · exact a.2 _ he i rfl

/-! ## 改過的字跟著段落走 -/

/-- 配到第 `i` 段底稿的那一段。 -/
def sideOf (r : Read) (i : Nat) : Option Nat := (r.baseOf.find? fun p => p.2 == i).map Prod.fst

theorem filter_key_nodup (i : Nat) : ∀ (l : List (Nat × Nat)), (l.map Prod.snd).Nodup →
    ((l.map fun p => (some p.2, [p.1])).filter fun e => e.1 == some i).flatMap Prod.snd
      = ((l.find? fun p => p.2 == i).map Prod.fst).toList := by
  intro l
  induction l with
  | nil => intro _; rfl
  | cons a as ih =>
    intro nd
    rw [List.map_cons, List.nodup_cons] at nd
    by_cases h : a.2 = i
    · have none_left : (as.map fun p => (some p.2, [p.1])).filter (fun e => e.1 == some i) = [] := by
        rw [List.filter_eq_nil_iff]
        intro e he
        rw [List.mem_map] at he
        obtain ⟨p, hp, rfl⟩ := he
        simp
        intro c
        exact nd.1 (h ▸ c ▸ List.mem_map_of_mem hp)
      simp [h, none_left]
    · simp [h, ih nd.2]

/-- **另一邊改過的字跟著段落走**：重排後，配得到底稿的那些段落，剛好照新順序一個接一個，各在自己那段底稿的位置。 -/
theorem edit_follows_paragraph (L : Layout) (n s : Nat) (moves pairs : List (Nat × Nat)) (movedBy order out : List Nat)
    (hr : L.r.baseOf = (readSide n s moves pairs).baseOf ∧ L.r.rest = (readSide n s moves pairs).rest)
    (h : laidOut L s movedBy order = some out) :
    out.filter (fun j => decide (j ∈ L.r.baseOf.map Prod.fst)) = order.filterMap (sideOf L.r) := by
  have rd := read_side_places_every_paragraph n s moves pairs
  have ndS : (L.r.baseOf.map Prod.fst ++ L.r.rest.flatMap Rest.side).Nodup := by
    rw [hr.1, hr.2]; exact rd.1.nodup_iff.2 List.nodup_range
  have ndB : (L.r.baseOf.map Prod.snd).Nodup := by
    rw [hr.1]; exact (List.pairwise_append.1 (rd.2.nodup_iff.2 List.nodup_range)).1
  unfold laidOut at h
  dsimp only at h
  split at h
  · cases h
  · rw [Option.map_eq_some_iff] at h
    obtain ⟨es, hes, rfl⟩ := h
    have unpaired : ∀ e ∈ es.flatten, ∀ j ∈ e.2, j ∉ L.r.baseOf.map Prod.fst := by
      intro e he j hj c
      have a := (allSome_rest L s order _ j L.r.rest es hes).1
      have : 0 < (es.flatten.flatMap Prod.snd).count j := List.count_pos_iff.2 (List.mem_flatMap.2 ⟨e, he, hj⟩)
      rw [a] at this
      exact (List.pairwise_append.1 ndS).2.2 j c j (List.count_pos_iff.1 this) rfl
    have at_ : ∀ k : Option Nat,
        (((L.r.baseOf.map (fun p => (some p.2, [p.1])) ++ es.flatten).filter fun e => e.1 == k).flatMap Prod.snd).filter
          (fun j => decide (j ∈ L.r.baseOf.map Prod.fst)) = (k.bind (sideOf L.r)).toList := by
      intro k
      rw [List.filter_append, List.flatMap_append, List.filter_append]
      have second : ((es.flatten.filter fun e => e.1 == k).flatMap Prod.snd).filter
          (fun j => decide (j ∈ L.r.baseOf.map Prod.fst)) = [] := by
        rw [List.filter_eq_nil_iff]
        intro j hj
        rw [List.mem_flatMap] at hj
        obtain ⟨e, he, hje⟩ := hj
        simpa using unpaired e (List.mem_filter.1 he).1 j hje
      rw [second, List.append_nil]
      cases k with
      | none =>
        have : (L.r.baseOf.map fun p => (some p.2, [p.1])).filter (fun e => e.1 == none) = [] := by
          rw [List.filter_eq_nil_iff]
          intro e he
          rw [List.mem_map] at he
          obtain ⟨p, _, rfl⟩ := he
          simp
        rw [this]; rfl
      | some i =>
        rw [filter_key_nodup i L.r.baseOf ndB]
        unfold sideOf
        rw [Option.bind_some]
        cases hf : L.r.baseOf.find? (fun p => p.2 == i) with
        | none => rfl
        | some p =>
          have : p.1 ∈ L.r.baseOf.map Prod.fst := List.mem_map_of_mem (List.mem_of_find?_eq_some hf)
          simp [this]
    unfold gather
    rw [List.filter_flatMap]
    simp only [at_]
    rw [List.flatMap_cons, Option.bind_none, Option.toList_none, List.nil_append, List.flatMap_map]
    clear hes at_ unpaired
    induction order with
    | nil => rfl
    | cons a as ih =>
      rw [List.flatMap_cons, ih, Option.bind_some, List.filterMap_cons]
      cases sideOf L.r a <;> rfl

/-! ## 排順序：每段底稿剛好一次 -/

theorem insertAfter_perm (f i : Nat) : ∀ l : List Nat, (insertAfter f i l).Perm (i :: l) := by
  intro l
  induction l with
  | nil => exact .refl _
  | cons x xs ih =>
    unfold insertAfter
    split
    · exact .swap _ _ _
    · exact (ih.cons x).trans (.swap _ _ _)

theorem place_perm (others : Nat → Bool) (seq list : List Nat) (s i : Nat) :
    (place others seq list s i).Perm (i :: list.erase i) := by
  unfold place
  dsimp only
  split
  · exact .refl _
  · exact insertAfter_perm _ _ _

/-- 一串沒有重複、只在 `all` 裡的段落。 -/
structure Sound (all : Nat → Prop) (list : List Nat) : Prop where
  nodup : list.Nodup
  within : ∀ x ∈ list, all x

theorem place_sound {all : Nat → Prop} {others : Nat → Bool} {seq list : List Nat} {s i : Nat} (h : Sound all list)
    (hi : all i) : Sound all (place others seq list s i) ∧ (∀ x, x ∈ place others seq list s i ↔ x = i ∨ x ∈ list) := by
  have p := place_perm others seq list s i
  have mem : ∀ x, x ∈ place others seq list s i ↔ x = i ∨ x ∈ list := by
    intro x
    rw [p.mem_iff, List.mem_cons, h.nodup.mem_erase_iff]
    by_cases c : x = i <;> simp [c]
  refine ⟨⟨p.nodup_iff.2 (List.nodup_cons.2 ⟨fun c => (h.nodup.mem_erase_iff.1 c).1 rfl, h.nodup.erase _⟩), ?_⟩, mem⟩
  intro x hx
  rcases (mem x).1 hx with rfl | c
  · exact hi
  · exact h.within x c

theorem fold_place {all : Nat → Prop} (others : Nat → Bool) (r : Mover) (hr : ∀ i ∈ r.moved, all i) :
    ∀ (steps : List Nat) (list : List Nat), Sound all list →
      let out := steps.foldl (fun list s =>
        if r.seq.getD s 0 ∈ r.moved then place others r.seq list s (r.seq.getD s 0) else list) list
      Sound all out ∧ (∀ x ∈ list, x ∈ out) ∧ (∀ s ∈ steps, r.seq.getD s 0 ∈ r.moved → r.seq.getD s 0 ∈ out) := by
  intro steps
  induction steps with
  | nil => intro list h; exact ⟨h, fun _ hx => hx, fun _ hs => by cases hs⟩
  | cons a as ih =>
    intro list h out
    by_cases c : r.seq.getD a 0 ∈ r.moved
    · have p := place_sound (others := others) (seq := r.seq) (s := a) h (hr _ c)
      have q := ih _ p.1
      have e : out = as.foldl (fun list s =>
          if r.seq.getD s 0 ∈ r.moved then place others r.seq list s (r.seq.getD s 0) else list)
          (place others r.seq list a (r.seq.getD a 0)) := by simp only [out, List.foldl_cons, if_pos c]
      rw [e]
      refine ⟨q.1, fun x hx => q.2.1 x ((p.2 x).2 (.inr hx)), fun s hs hm => ?_⟩
      rcases List.mem_cons.1 hs with rfl | hs
      · exact q.2.1 _ ((p.2 _).2 (.inl rfl))
      · exact q.2.2 s hs hm
    · have q := ih list h
      have e : out = as.foldl (fun list s =>
          if r.seq.getD s 0 ∈ r.moved then place others r.seq list s (r.seq.getD s 0) else list) list := by
        simp only [out, List.foldl_cons, if_neg c]
      rw [e]
      refine ⟨q.1, q.2.1, fun s hs hm => ?_⟩
      rcases List.mem_cons.1 hs with rfl | hs
      · exact absurd hm c
      · exact q.2.2 s hs hm

theorem placeSide_spec {all : Nat → Prop} (movedBy : List Nat) (r : Mover) (hr : ∀ i ∈ r.moved, all i)
    (hs : ∀ i ∈ r.moved, i ∈ r.seq) (list : List Nat) (h : Sound all list) :
    Sound all (placeSide movedBy r list) ∧ (∀ x ∈ list, x ∈ placeSide movedBy r list) ∧
      (∀ i ∈ r.moved, i ∈ placeSide movedBy r list) := by
  have q := fold_place (all := all) (fun i => decide (i ∈ movedBy) && decide (i ∉ r.moved)) r hr
    (List.range r.seq.length) list h
  refine ⟨q.1, q.2.1, fun i hi => ?_⟩
  obtain ⟨k, hk, e⟩ := List.mem_iff_getElem.1 (hs i hi)
  have ek : r.seq.getD k 0 = i := by rw [List.getD_eq_getElem?_getD, List.getElem?_eq_getElem hk]; exact e
  exact ek ▸ q.2.2 k (List.mem_range.2 hk) (ek.symm ▸ hi)

theorem placeAll_spec {all : Nat → Prop} (movedBy : List Nat) : ∀ (rs : List Mover),
    (∀ r ∈ rs, ∀ i ∈ r.moved, all i) → (∀ r ∈ rs, ∀ i ∈ r.moved, i ∈ r.seq) →
    ∀ list, Sound all list →
      let out := rs.foldl (fun list r => placeSide movedBy r list) list
      Sound all out ∧ (∀ x ∈ list, x ∈ out) ∧ (∀ r ∈ rs, ∀ i ∈ r.moved, i ∈ out) := by
  intro rs
  induction rs with
  | nil => intro _ _ list h; exact ⟨h, fun _ hx => hx, fun _ hr => by cases hr⟩
  | cons r more ih =>
    intro ha hs list h
    have p := placeSide_spec (all := all) movedBy r (ha r (List.mem_cons_self ..)) (hs r (List.mem_cons_self ..)) list h
    have q := ih (fun r' hr' => ha r' (List.mem_cons_of_mem _ hr')) (fun r' hr' => hs r' (List.mem_cons_of_mem _ hr')) _ p.1
    refine ⟨q.1, fun x hx => q.2.1 x (p.2.1 x hx), fun r' hr' i hi => ?_⟩
    rcases List.mem_cons.1 hr' with rfl | hr'
    · exact q.2.1 i (p.2.2 i hi)
    · exact q.2.2 r' hr' i hi

/-- **排出來的順序，每段底稿剛好一次**。前提（`readSide` 給的每一邊都是這樣）：搬的段落是底稿的，也在那一邊的順序裡。 -/
theorem order_list_holds_each_once (n : Nat) (rs : List Mover) (hn : ∀ r ∈ rs, ∀ i ∈ r.moved, i < n)
    (hs : ∀ r ∈ rs, ∀ i ∈ r.moved, i ∈ r.seq) : (orderList n rs).Perm (List.range n) := by
  have start : Sound (· < n) ((List.range n).filter fun i => decide (i ∉ movedByAll rs)) :=
    ⟨List.nodup_range.filter _, fun x hx => List.mem_range.1 (List.mem_filter.1 hx).1⟩
  have q := placeAll_spec (all := (· < n)) (movedByAll rs) rs hn hs _ start
  refine List.perm_iff_count.2 fun x => ?_
  have mem : x ∈ orderList n rs ↔ x ∈ List.range n := by
    refine ⟨fun hx => List.mem_range.2 (q.1.within x hx), fun hx => ?_⟩
    by_cases c : x ∈ movedByAll rs
    · obtain ⟨r, hr, hx'⟩ := List.mem_flatMap.1 c
      exact q.2.2 r hr x hx'
    · exact q.2.1 x (List.mem_filter.2 ⟨hx, by simpa using c⟩)
  by_cases h : x ∈ List.range n
  · have nd : (orderList n rs).Nodup := q.1.nodup
    rw [count_once _ nd x (mem.2 h), count_once _ List.nodup_range x h]
  · rw [List.count_eq_zero.2 h, List.count_eq_zero.2 fun c => h (mem.1 c)]

theorem moved_order_holds_each_once (n : Nat) (rs : List Mover) (o : List Nat) (hn : ∀ r ∈ rs, ∀ i ∈ r.moved, i < n)
    (hs : ∀ r ∈ rs, ∀ i ∈ r.moved, i ∈ r.seq) (h : movedOrder n rs = some o) : o.Perm (List.range n) := by
  unfold movedOrder at h
  dsimp only at h
  split at h
  · cases h; exact order_list_holds_each_once n rs hn hs
  · cases h

/-- **給了順序就照每一邊**：每一邊搬的與沒人搬的段落，在結果裡的先後和那一邊一樣。（靠的是最後那道檢查，不是排法本身。） -/
theorem order_follows_every_mover (n : Nat) (rs : List Mover) (o : List Nat) (h : movedOrder n rs = some o) :
    ∀ r ∈ rs, (r.seq.filter (speaks (movedByAll rs) r)).Sublist o := by
  unfold movedOrder at h
  dsimp only at h
  split at h
  · rename_i c
    cases h
    rw [Bool.and_eq_true] at c
    intro r hr
    exact List.isSublist_iff_sublist.1 (List.all_eq_true.1 c.1 r hr)
  · cases h

/-! ## 收到的先後不影響順序 -/

theorem eq_of_sorted_keys {α : Type} : ∀ (l₁ l₂ : List (String × α)), l₁.Perm l₂ →
    l₁.Pairwise (fun a b => a.1 ≤ b.1) → l₂.Pairwise (fun a b => a.1 ≤ b.1) → (l₁.map Prod.fst).Nodup → l₁ = l₂ := by
  intro l₁ l₂ p s₁ s₂ nd
  refine List.Perm.eq_of_sorted (le := fun a b => a.1 ≤ b.1) ?_ s₁ s₂ p
  intro a b ha hb hab hba
  have key : a.1 = b.1 := String.le_antisymm hab hba
  have hb' : b ∈ l₁ := p.mem_iff.2 hb
  clear s₁ s₂ p hab hba hb
  induction l₁ with
  | nil => cases ha
  | cons c cs ih =>
    rw [List.map_cons, List.nodup_cons] at nd
    rcases List.mem_cons.1 ha with ha' | ha' <;> rcases List.mem_cons.1 hb' with hb'' | hb''
    · exact ha'.trans hb''.symm
    · exact absurd (List.mem_map_of_mem (f := Prod.fst) hb'') (by rw [← key, ha']; exact nd.1)
    · exact absurd (List.mem_map_of_mem (f := Prod.fst) ha') (by rw [key, hb'']; exact nd.1)
    · exact ih nd.2 ha' hb''

theorem sorted_by_key {α : Type} (l : List (String × α)) :
    (l.mergeSort fun a b => decide (a.1 ≤ b.1)).Pairwise (fun a b => a.1 ≤ b.1) := by
  have := List.sorted_mergeSort (le := fun a b : String × α => decide (a.1 ≤ b.1))
    (fun a b c h₁ h₂ => by
      simp only [decide_eq_true_eq] at *
      exact String.le_trans h₁ h₂)
    (fun a b => by
      simp only [Bool.or_eq_true, decide_eq_true_eq]
      exact String.le_total a.1 b.1) l
  exact this.imp fun h => by simpa using h

/-- **同一批版本，收到的先後不影響順序**。前提：各版的文字互不相同（`composeMoved` 先拿掉重複的）。 -/
theorem same_sides_same_order (n : Nat) (l₁ l₂ : List (String × Mover)) (p : l₁.Perm l₂) (nd : (l₁.map Prod.fst).Nodup) :
    orderFor n l₁ = orderFor n l₂ := by
  have m₁ := List.mergeSort_perm l₁ fun a b => decide (a.1 ≤ b.1)
  have m₂ := List.mergeSort_perm l₂ fun a b => decide (a.1 ≤ b.1)
  have e := eq_of_sorted_keys _ _ (m₁.trans (p.trans m₂.symm)) (sorted_by_key l₁) (sorted_by_key l₂)
    ((m₁.map Prod.fst).nodup_iff.2 nd)
  unfold orderFor
  rw [e]

/-! ## 兩邊搬同一段：留拖得晚的 -/

theorem latest_spec (t : Nat → Nat) : ∀ (more : List Nat) (a : Nat),
    latest t a more ∈ a :: more ∧ ∀ m ∈ a :: more, t m ≤ t (latest t a more) := by
  intro more
  induction more with
  | nil => intro a; simp [latest]
  | cons b more ih =>
    intro a
    have h := ih (if t a < t b then b else a)
    have c : latest t a (b :: more) = latest t (if t a < t b then b else a) more := rfl
    rw [c]
    refine ⟨?_, ?_⟩
    · rcases List.mem_cons.1 h.1 with e | e
      · rw [e]; split <;> simp
      · exact List.mem_cons_of_mem _ (List.mem_cons_of_mem _ e)
    · have top := h.2 _ (List.mem_cons_self ..)
      intro m hm
      rcases List.mem_cons.1 hm with rfl | hm
      · split at top <;> split <;> omega
      · rcases List.mem_cons.1 hm with rfl | hm
        · split at top <;> split <;> omega
        · exact h.2 m (List.mem_cons_of_mem _ hm)

/-- **同一段兩邊以上搬、每一邊都有紀錄、時間互不相同：只有拖得最晚的那一邊留著**。 -/
theorem later_move_stands (rs : List Mover) (i k : Nat) (hk : k ∈ moversOf rs i) (two : 2 ≤ (moversOf rs i).length)
    (timed : ∀ m ∈ moversOf rs i, (timeOf rs i m).isSome)
    (apart : ∀ a ∈ moversOf rs i, ∀ b ∈ moversOf rs i, (timeOf rs i a).getD 0 = (timeOf rs i b).getD 0 → a = b) :
    loses rs k i = false ↔ ∀ m ∈ moversOf rs i, m ≠ k → (timeOf rs i m).getD 0 < (timeOf rs i k).getD 0 := by
  unfold loses
  match hm : moversOf rs i with
  | [] => rw [hm] at two; simp at two
  | [a] => rw [hm] at two; simp at two
  | a :: b :: more =>
    rw [hm] at hk timed apart
    have l := latest_spec (fun m => (timeOf rs i m).getD 0) (b :: more) a
    have all : (a :: b :: more).all (fun m => (timeOf rs i m).isSome) = true := List.all_eq_true.2 timed
    simp only [all, hk, decide_true, Bool.and_self, Bool.true_and, bne_eq_false_iff_eq]
    constructor
    · intro e m hm' ne
      have le := l.2 m hm'
      rw [e] at le
      rcases Nat.lt_or_eq_of_le le with c | c
      · exact c
      · exact absurd (apart m hm' k hk c) ne
    · intro h
      apply Classical.byContradiction
      intro ne
      have h1 := h _ l.1 ne
      have h2 := l.2 k hk
      omega

/-- 讓出去只會讓搬的段落變少。 -/
theorem settle_shrinks (rs : List Mover) (r : Mover) (h : r ∈ settle rs) :
    ∃ o ∈ rs, r.seq = o.seq ∧ ∀ i ∈ r.moved, i ∈ o.moved := by
  obtain ⟨k, hk, e⟩ := List.mem_iff_getElem.1 h
  have hk' : k < rs.length := by simpa [settle] using hk
  refine ⟨rs[k], List.getElem_mem hk', ?_⟩
  have : r = { rs[k] with moved := rs[k].moved.filter fun i => !loses rs k i } := by
    rw [← e]; simp [settle]
  subst this
  exact ⟨rfl, fun i hi => (List.mem_filter.1 hi).1⟩

/-- **從讀各邊到排順序，前提全部自己成立**：每一邊是 `readSide` 的結果（怎麼猜都行），讓完之後排出來的順序是底稿的一個排列。 -/
theorem read_sides_order (n : Nat) (rs : List Mover) (o : List Nat)
    (read : ∀ r ∈ rs, ∃ s moves pairs, r.seq = (readSide n s moves pairs).sequence ∧ r.moved = (readSide n s moves pairs).moved)
    (h : movedOrder n (settle rs) = some o) : o.Perm (List.range n) := by
  have both : ∀ r ∈ settle rs, ∀ i ∈ r.moved, i < n ∧ i ∈ r.seq := by
    intro r hr i hi
    obtain ⟨o', ho, eq, sub⟩ := settle_shrinks rs r hr
    obtain ⟨s, moves, pairs, es, em⟩ := read o' ho
    have := read_side_moved_in_sequence n s moves pairs i (em ▸ sub i hi)
    exact ⟨this.1, by rw [eq, es]; exact this.2⟩
  exact moved_order_holds_each_once n _ o (fun r hr i hi => (both r hr i hi).1) (fun r hr i hi => (both r hr i hi).2) h

/-! ## 併段撞上搬移 -/

theorem glued_snoc (g : String) (a : String) (l : List String) (y : String) :
    glued g (a :: l ++ [y]) = glued g (a :: l) ++ g ++ y := by
  simp [glued, List.foldl_append]

theorem joinLoop_spec (B : List String) (v g : String) (frm : Nat) (hf : frm < B.length) :
    ∀ (fuel to : Nat) (text : String) (r : Nat × Nat), frm < to → to ≤ B.length →
      text = glued g ((B.drop frm).take (to - frm)) → joinLoop B v g frm fuel to text = some r →
      r.1 = frm ∧ frm + 1 < r.2 ∧ glued g ((B.drop r.1).take (r.2 - r.1)) = v := by
  intro fuel
  induction fuel with
  | zero => intro to text r _ _ _ h; cases h
  | succ fuel ih =>
    intro to text r hlt hle ht h
    unfold joinLoop at h
    split at h
    · rename_i c
      refine ih (to + 1) _ r (by omega) (by omega) ?_ h
      have e : (B.drop frm).take (to + 1 - frm) = (B.drop frm).take (to - frm) ++ [B.getD to ""] := by
        rw [show to + 1 - frm = (to - frm) + 1 by omega, List.take_add_one, List.getElem?_drop,
          show frm + (to - frm) = to by omega, List.getElem?_eq_getElem c.2]
        simp [List.getD_eq_getElem?_getD, List.getElem?_eq_getElem c.2]
      have cons : (B.drop frm).take (to - frm) = B[frm] :: (B.drop (frm + 1)).take (to - frm - 1) := by
        rw [List.drop_eq_getElem_cons hf, show to - frm = (to - frm - 1) + 1 by omega, List.take_succ_cons]
        simp
      rw [e, cons, glued_snoc, ← cons, ← ht]
    · split at h
      · rename_i c
        cases h
        exact ⟨rfl, c.1, ht ▸ c.2⟩
      · cases h

/-- **併段撞上搬移，拆回去的那一段只換成它逐字併起來的那幾段底稿**：兩段以上，中間是換行、空字或一個空格。
所以併起來的那一段（在底稿沒有的那個字串）不會出現在那一邊，也就不會列給人選。 -/
theorem join_undone_only (B held : List String) (others : List (List Nat × List Nat)) (v : String) :
    undoJoin B held others v = [v] ∨
    ∃ frm to, ∃ g ∈ GLUE, frm + 1 < to ∧ glued g ((B.drop frm).take (to - frm)) = v ∧
      undoJoin B held others v = (B.drop frm).take (to - frm) := by
  unfold undoJoin
  split
  · exact .inl rfl
  · dsimp only
    split
    · exact .inl rfl
    · rename_i frm to hj
      split
      · refine .inr ⟨frm, to, ?_⟩
        unfold joinOf at hj
        obtain ⟨a, ha, hg⟩ := List.exists_of_findSome?_eq_some hj
        obtain ⟨g, hg1, hg2⟩ := List.exists_of_findSome?_eq_some hg
        have lt : a < B.length := List.mem_range.1 (List.mem_filter.1 ha).1
        have first : B.getD a "" = glued g ((B.drop a).take (a + 1 - a)) := by
          rw [show a + 1 - a = 1 by omega, List.drop_eq_getElem_cons lt, List.take_succ_cons, List.take_zero]
          simp [glued, List.getD_eq_getElem?_getD, List.getElem?_eq_getElem lt]
        have s := joinLoop_spec B v g a lt _ _ _ _ (by omega) (by omega) first hg2
        simp only at s
        obtain ⟨e, h1, h2⟩ := s
        subst e
        exact ⟨g, hg1, h1, h2, rfl⟩
      · exact .inl rfl

/-! ## 接到段落合併 -/

/-- **搬動那條路也不掉新段落**：底稿照新順序排、每一邊重排後交段落合併（配對怎麼猜都行），某一邊寫的、底稿沒有的段落，
在內文或選項裡。 -/
theorem moved_keeps_words (B S : List String) (order out : List Nat) (s : Nat) (hs : S.length = s) (perm : out.Perm (List.range s))
    (ws : List Writer) (w : Writer) (hw : w ∈ ws) (text : w.text = out.map fun j => S.getD j "")
    (before : Nat × Nat → Nat × Nat → Bool) (asks : List Ask) (reject : Bool) (a : Answer) (u : Para) (new : u ∉ B)
    (hu : u ∈ S)
    (h : merge (order.filterMap fun i => B[i]?) (cutSides (order.filterMap fun i => B[i]?) ws)
      (replayOrder before (cutSides (order.filterMap fun i => B[i]?) ws)) asks reject = some a) :
    u ∈ a.merged ∨ u ∈ a.offered.flatten := by
  have k := any_guess_keeps_words _ ws before asks reject a h w hw u ?_ ?_
  · rcases k with k | ⟨v, hv, huv⟩
    · exact .inl k
    · exact .inr (List.mem_flatten.2 ⟨v, hv, huv⟩)
  rotate_left
  · intro c
    obtain ⟨i, _, hi⟩ := List.mem_filterMap.1 c
    exact new (List.mem_of_getElem? hi)
  · obtain ⟨j, hj, e⟩ := List.mem_iff_getElem.1 hu
    rw [text, List.mem_map]
    refine ⟨j, perm.mem_iff.2 (List.mem_range.2 (hs ▸ hj)), ?_⟩
    rw [List.getD_eq_getElem?_getD, List.getElem?_eq_getElem hj]
    exact e

end Onden.ParagraphMerge
