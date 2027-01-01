/-
任何歷史都成立的兩條（README「重播」）：每個打過的字剛好一格（`every_char_once`、`in_text_iff_not_deleted`）、刪掉的不會回來（`deleted_stays`）。
兩條都不看插入掃描把字放在哪裡，只看它是「放進一格」。
-/
import Onden.Replay

namespace Onden.Replay

/-- 這些修改打過的字。 -/
def typed (es : List Edit) : List Nat := es.flatMap fun e => e.ops.flatMap (·.ins)

def sig (x : Item) : Nat × Nat := (x.id, x.ch)

/-- 一步（刪或插）前後：`a` 是新打的字的 (號碼, 字)，`d` 是新刪掉的號碼。 -/
structure Moves (l l' : List Item) (a : List (Nat × Nat)) (d : List Nat) : Prop where
  sigs : (l'.map sig).Perm (l.map sig ++ a)
  dead : ∀ x ∈ l', x.deleted = true → x.id ∈ d ∨ ∃ y ∈ l, y.deleted = true ∧ y.id = x.id
  kept : ∀ y ∈ l, ∃ x ∈ l', x.id = y.id ∧ x.ch = y.ch ∧ (y.deleted = true → x.deleted = true)
  gone : ∀ i ∈ d, ∃ x ∈ l', x.id = i ∧ x.deleted = true

theorem Moves.refl (l : List Item) : Moves l l [] [] :=
  ⟨by simp, fun x hx h => .inr ⟨x, hx, h, rfl⟩, fun y hy => ⟨y, hy, rfl, rfl, id⟩, by simp⟩

theorem Moves.trans {l₁ l₂ l₃ a b d e} (h : Moves l₁ l₂ a d) (k : Moves l₂ l₃ b e) : Moves l₁ l₃ (a ++ b) (d ++ e) := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · refine k.sigs.trans ?_
    rw [← List.append_assoc]
    exact h.sigs.append_right b
  · intro x hx hdel
    rcases k.dead x hx hdel with h' | ⟨y, hy, hyd, hyi⟩
    · exact .inl (List.mem_append_right _ h')
    · rcases h.dead y hy hyd with h'' | ⟨z, hz, hzd, hzi⟩
      · exact .inl (List.mem_append_left _ (hyi ▸ h''))
      · exact .inr ⟨z, hz, hzd, hzi.trans hyi⟩
  · intro y hy
    obtain ⟨x, hx, h1, h2, h3⟩ := h.kept y hy
    obtain ⟨z, hz, k1, k2, k3⟩ := k.kept x hx
    exact ⟨z, hz, k1.trans h1, k2.trans h2, fun q => k3 (h3 q)⟩
  · intro i hi
    rcases List.mem_append.mp hi with hi | hi
    · obtain ⟨x, hx, h1, h2⟩ := h.gone i hi
      obtain ⟨z, hz, k1, _, k3⟩ := k.kept x hx
      exact ⟨z, hz, k1.trans h1, k3 h2⟩
    · exact k.gone i hi

/-- 只改 `state` 不算任何事。 -/
theorem Moves.restate (l : List Item) (f : Item → Int) : Moves l (l.map fun x => { x with state := f x }) [] [] := by
  refine ⟨?_, ?_, ?_, by simp⟩
  · simp [List.map_map, Function.comp_def, sig]
    exact List.Perm.refl _
  · intro x hx hdel
    obtain ⟨y, hy, rfl⟩ := List.mem_map.mp hx
    exact .inr ⟨y, hy, hdel, rfl⟩
  · intro y hy
    exact ⟨_, List.mem_map.mpr ⟨y, hy, rfl⟩, rfl, rfl, id⟩

theorem seek_split : ∀ (l : List Item) (n : Nat) pre suf, seek n l = some (pre, suf) → pre ++ suf = l
  | l, 0, pre, suf, h => by simp [seek] at h; obtain ⟨rfl, rfl⟩ := h; rfl
  | [], n + 1, pre, suf, h => by simp [seek] at h
  | x :: l, n + 1, pre, suf, h => by
    simp only [seek] at h
    split at h
    · rename_i p s hs
      simp at h
      obtain ⟨rfl, rfl⟩ := h
      simp [seek_split l _ p s hs]
    · simp at h

theorem Moves.cons {l l' a d} (x : Item) (h : Moves l l' a d) : Moves (x :: l) (x :: l') a d := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · simpa using h.sigs.cons (sig x)
  · intro y hy hdel
    rcases List.mem_cons.mp hy with rfl | hy
    · exact .inr ⟨y, by simp, hdel, rfl⟩
    · rcases h.dead y hy hdel with h' | ⟨z, hz, h1, h2⟩
      · exact .inl h'
      · exact .inr ⟨z, List.mem_cons_of_mem _ hz, h1, h2⟩
  · intro y hy
    rcases List.mem_cons.mp hy with rfl | hy
    · exact ⟨y, by simp, rfl, rfl, id⟩
    · obtain ⟨z, hz, h'⟩ := h.kept y hy
      exact ⟨z, List.mem_cons_of_mem _ hz, h'⟩
  · intro i hi
    obtain ⟨z, hz, h'⟩ := h.gone i hi
    exact ⟨z, List.mem_cons_of_mem _ hz, h'⟩

theorem Moves.prefix {l l' a d} (pre : List Item) (h : Moves l l' a d) : Moves (pre ++ l) (pre ++ l') a d := by
  induction pre with
  | nil => exact h
  | cons x _ ih => exact ih.cons x

theorem killFirst_moves : ∀ (l l' : List Item) (i : Nat), killFirst l = some (l', i) → Moves l l' [] [i]
  | [], _, _, h => by simp [killFirst] at h
  | x :: l, l', i, h => by
    simp only [killFirst] at h
    split at h
    · simp at h
      obtain ⟨rfl, rfl⟩ := h
      refine ⟨by simp [sig], ?_, ?_, ?_⟩
      · intro y hy hdel
        rcases List.mem_cons.mp hy with rfl | hy
        · exact .inl (by simp)
        · exact .inr ⟨y, List.mem_cons_of_mem _ hy, hdel, rfl⟩
      · intro y hy
        rcases List.mem_cons.mp hy with rfl | hy
        · exact ⟨_, List.mem_cons_self .., rfl, rfl, fun _ => rfl⟩
        · exact ⟨y, List.mem_cons_of_mem _ hy, rfl, rfl, id⟩
      · intro j hj
        simp at hj
        subst hj
        exact ⟨_, List.mem_cons_self .., rfl, rfl⟩
    · split at h
      · rename_i l₁ i₁ hk
        simp at h
        obtain ⟨rfl, rfl⟩ := h
        exact (killFirst_moves l _ _ hk).cons x
      · simp at h

theorem removeAt_moves (pos : Nat) (l l' : List Item) (i : Nat) (h : removeAt pos l = some (l', i)) : Moves l l' [] [i] := by
  unfold removeAt at h
  split at h
  · rename_i pre suf hs
    split at h
    · rename_i suf' j hk
      simp at h
      obtain ⟨rfl, rfl⟩ := h
      have := (killFirst_moves _ _ _ hk).prefix pre
      rwa [seek_split _ _ _ _ hs] at this
    · simp at h
  · simp at h

theorem remove_moves (pos : Nat) : ∀ (n : Nat) (l l' : List Item) (is : List Nat), remove pos n l = some (l', is) → Moves l l' [] is
  | 0, l, l', is, h => by simp [remove] at h; obtain ⟨rfl, rfl⟩ := h; exact .refl _
  | n + 1, l, l', is, h => by
    simp only [remove] at h
    split at h
    · rename_i l₁ i h₁
      split at h
      · rename_i l₂ js h₂
        simp at h
        obtain ⟨rfl, rfl⟩ := h
        exact (removeAt_moves _ _ _ _ h₁).trans (remove_moves pos n _ _ _ h₂)
      · simp at h
    · simp at h

/-- 從 `first` 起編號的一串字。 -/
def numbered (first : Nat) : List Nat → List (Nat × Nat)
  | [] => []
  | c :: cs => (first, c) :: numbered (first + 1) cs

theorem run_sig : ∀ (cs : List Nat) (first : Nat) ol orr s, (run first ol orr s cs).map sig = numbered first cs
  | [], _, _, _, _ => rfl
  | c :: cs, first, ol, orr, s => by simp [run, numbered, sig, run_sig cs]

theorem run_alive : ∀ (cs : List Nat) (first : Nat) ol orr s, ∀ x ∈ run first ol orr s cs, x.deleted = false
  | [], _, _, _, _ => by simp [run]
  | c :: cs, first, ol, orr, s => by
    intro x hx
    simp only [run, List.mem_cons] at hx
    rcases hx with rfl | hx
    · rfl
    · exact run_alive cs _ _ _ _ x hx

theorem insertAt_moves (done : List Rec) (cur : Key) (next pos : Nat) (cs : List Nat) (l l' : List Item)
    (h : insertAt done cur next pos cs l = some l') : Moves l l' (numbered next cs) [] := by
  unfold insertAt at h
  split at h
  · rename_i pre suf hs
    simp only [Option.some.injEq] at h
    have hl := seek_split _ _ _ _ hs
    generalize hn : scan _ _ _ _ _ _ _ _ = n at h
    generalize hol : (pre.getLast?).map (·.id) = ol at h
    generalize hor : (suf.find? _).map (·.id) = orr at h
    have hmem : ∀ x, x ∈ l' ↔ x ∈ l ∨ x ∈ run next ol orr 0 cs := by
      intro x
      rw [← h, ← hl]
      conv => rhs; rw [← List.take_append_drop n suf]
      simp only [List.mem_append]
      constructor
      · rintro (((h1 | h1) | h1) | h1) <;> simp [h1]
      · rintro ((h1 | h1 | h1) | h1) <;> simp [h1]
    refine ⟨?_, ?_, ?_, by simp⟩
    · rw [← h, ← hl, ← run_sig cs next ol orr 0]
      conv => rhs; rw [← List.take_append_drop n suf]
      simp only [List.map_append, List.append_assoc]
      exact (List.perm_append_comm.append_left _).append_left _
    · intro x hx hdel
      rcases (hmem x).mp hx with hx | hx
      · exact .inr ⟨x, hx, hdel, rfl⟩
      · rw [run_alive _ _ _ _ _ x hx] at hdel
        cases hdel
    · intro y hy
      exact ⟨y, (hmem y).mpr (.inl hy), rfl, rfl, id⟩
  · simp at h

theorem numbered_append : ∀ (a b : List Nat) (n : Nat), numbered n (a ++ b) = numbered n a ++ numbered (n + a.length) b
  | [], b, n => by simp [numbered]
  | c :: a, b, n => by
    simp only [List.cons_append, numbered, numbered_append a b, List.length_cons]
    rw [show n + 1 + a.length = n + (a.length + 1) by omega]

theorem numbered_fst : ∀ (cs : List Nat) (n : Nat), (numbered n cs).map (·.1) = List.range' n cs.length
  | [], _ => rfl
  | c :: cs, n => by simp [numbered, numbered_fst cs, List.range'_succ]

theorem numbered_snd : ∀ (cs : List Nat) (n : Nat), (numbered n cs).map (·.2) = cs
  | [], _ => rfl
  | c :: cs, n => by simp [numbered, numbered_snd cs]

theorem applyOps_moves (done : List Rec) (cur : Key) :
    ∀ (ops : List Op) (off : Int) (l : List Item) (next : Nat) (ins del : List Nat) l' next' ins' del',
      applyOps done cur ops off l next ins del = some (l', next', ins', del') →
      ∃ d, del' = del ++ d ∧ next' = next + (ops.flatMap (·.ins)).length ∧ Moves l l' (numbered next (ops.flatMap (·.ins))) d
  | [], off, l, next, ins, del, l', next', ins', del', h => by
    simp [applyOps] at h
    obtain ⟨rfl, rfl, rfl, rfl⟩ := h
    exact ⟨[], by simp, by simp, .refl _⟩
  | op :: ops, off, l, next, ins, del, l', next', ins', del', h => by
    simp only [applyOps] at h
    split at h
    · simp at h
    · rename_i l₁ gone hr
      split at h
      · simp at h
      · rename_i l₂ hi
        obtain ⟨d, hd, hn, hm⟩ := applyOps_moves done cur ops _ _ _ _ _ _ _ _ _ h
        have m₁ := remove_moves _ _ _ _ _ hr
        have m₂ : Moves l₁ l₂ (numbered next op.ins) [] := by
          split at hi
          · rename_i he
            simp at hi
            subst hi
            rw [he]
            exact .refl _
          · exact insertAt_moves _ _ _ _ _ _ _ hi
        refine ⟨gone ++ d, by simp [hd], by simp [hn]; omega, ?_⟩
        have := (m₁.trans m₂).trans hm
        simpa [numbered_append] using this

/-- 走訪器記得的事：字的號碼是 `0 … next-1` 各一格；`deleted` 的字正是某一筆記著刪過的那些。 -/
structure Inv (w : Walker) : Prop where
  ids : (w.items.map (·.id)).Perm (List.range w.next)
  dead : ∀ x ∈ w.items, x.deleted = true ↔ ∃ r ∈ w.done, x.id ∈ r.deleted
  there : ∀ r ∈ w.done, ∀ i ∈ r.deleted, ∃ x ∈ w.items, x.id = i

theorem eq_of_id {l : List Item} (h : (l.map (·.id)).Nodup) {x y : Item} (hx : x ∈ l) (hy : y ∈ l) (e : x.id = y.id) : x = y := by
  induction l with
  | nil => cases hx
  | cons z l ih =>
    simp only [List.map_cons, List.nodup_cons] at h
    rcases List.mem_cons.mp hx with hx1 | hx1 <;> rcases List.mem_cons.mp hy with hy1 | hy1
    · rw [hx1, hy1]
    · exact absurd (List.mem_map.mpr ⟨y, hy1, by rw [← e, hx1]⟩) h.1
    · exact absurd (List.mem_map.mpr ⟨x, hx1, by rw [e, hy1]⟩) h.1
    · exact ih h.2 hx1 hy1

theorem add_moves (w w' : Walker) (e : Edit) (h : add w e = some w') :
    ∃ d ins, w'.done = ⟨e.key, e.parents, ins, d⟩ :: w.done ∧ w'.next = w.next + (e.ops.flatMap (·.ins)).length ∧
      Moves w.items w'.items (numbered w.next (e.ops.flatMap (·.ins))) d := by
  unfold add at h
  split at h
  · split at h
    · rename_i items next ins del hop
      simp only [Option.some.injEq] at h
      subst h
      obtain ⟨d, hd, hn, hm⟩ := applyOps_moves _ _ _ _ _ _ _ _ _ _ _ _ hop
      refine ⟨d, ins, by simp [hd], hn, ?_⟩
      have m0 : Moves w.items (switchTo w e.parents) [] [] := Moves.restate _ _
      simpa using m0.trans hm
    · simp at h
  · simp at h

theorem add_inv (w w' : Walker) (e : Edit) (hw : Inv w) (h : add w e = some w') :
    Inv w' ∧ (w'.items.map sig).Perm (w.items.map sig ++ numbered w.next (e.ops.flatMap (·.ins))) ∧
      w'.next = w.next + (e.ops.flatMap (·.ins)).length := by
  obtain ⟨d, ins, hdone, hnext, m⟩ := add_moves w w' e h
  have ids : (w'.items.map (·.id)).Perm (List.range w'.next) := by
    have := m.sigs.map (·.1)
    simp only [List.map_append, List.map_map, numbered_fst] at this
    have e1 : ((fun p : Nat × Nat => p.1) ∘ sig) = fun x : Item => x.id := rfl
    rw [e1] at this
    refine this.trans ?_
    rw [hnext, List.range_add, ← List.range'_eq_map_range]
    exact hw.ids.append_right _
  have nd : (w'.items.map (·.id)).Nodup := ids.nodup_iff.mpr List.nodup_range
  refine ⟨⟨ids, ?_, ?_⟩, m.sigs, hnext⟩
  · intro x hx
    rw [hdone]
    constructor
    · intro hdel
      rcases m.dead x hx hdel with h' | ⟨y, hy, hyd, hyi⟩
      · exact ⟨_, List.mem_cons_self .., h'⟩
      · obtain ⟨r, hr, hri⟩ := (hw.dead y hy).mp hyd
        exact ⟨r, List.mem_cons_of_mem _ hr, hyi ▸ hri⟩
    · rintro ⟨r, hr, hri⟩
      rcases List.mem_cons.mp hr with rfl | hr
      · obtain ⟨z, hz, hzi, hzd⟩ := m.gone _ hri
        rwa [eq_of_id nd hx hz hzi.symm]
      · obtain ⟨y, hy, hyi⟩ := hw.there r hr _ hri
        have hyd := (hw.dead y hy).mpr ⟨r, hr, hyi ▸ hri⟩
        obtain ⟨z, hz, hzi, _, hzd⟩ := m.kept y hy
        rw [eq_of_id nd hx hz (hyi.symm.trans hzi.symm)]
        exact hzd hyd
  · intro r hr i hi
    rw [hdone] at hr
    rcases List.mem_cons.mp hr with rfl | hr
    · obtain ⟨z, hz, hzi, _⟩ := m.gone _ hi
      exact ⟨z, hz, hzi⟩
    · obtain ⟨y, hy, hyi⟩ := hw.there r hr _ hi
      obtain ⟨z, hz, hzi, _⟩ := m.kept y hy
      exact ⟨z, hz, hzi.trans hyi⟩

theorem runAll_inv : ∀ (es : List Edit) (w w' : Walker), Inv w → runAll w es = some w' →
    Inv w' ∧ (w'.items.map sig).Perm (w.items.map sig ++ numbered w.next (typed es))
  | [], w, w', hw, h => by simp [runAll] at h; subst h; exact ⟨hw, by simp [typed, numbered]⟩
  | e :: es, w, w', hw, h => by
    simp only [runAll] at h
    split at h
    · rename_i w₁ h₁
      obtain ⟨i₁, p₁, n₁⟩ := add_inv w w₁ e hw h₁
      obtain ⟨i₂, p₂⟩ := runAll_inv es w₁ w' i₁ h
      refine ⟨i₂, p₂.trans ?_⟩
      have : typed (e :: es) = (e.ops.flatMap (·.ins)) ++ typed es := by simp [typed]
      rw [this, numbered_append, ← List.append_assoc, ← n₁]
      exact p₁.append_right _
    · simp at h

theorem baseItems_sig : ∀ (cs : List Nat) (i : Nat), (baseItems i cs).map sig = numbered i cs
  | [], _ => rfl
  | c :: cs, i => by simp [baseItems, numbered, sig, baseItems_sig cs]

theorem baseItems_alive : ∀ (cs : List Nat) (i : Nat), ∀ x ∈ baseItems i cs, x.deleted = false
  | [], _ => by simp [baseItems]
  | c :: cs, i => by
    intro x hx
    rcases List.mem_cons.mp hx with rfl | hx
    · rfl
    · exact baseItems_alive cs _ x hx

theorem start_inv (base : List Nat) : Inv (start base) := by
  refine ⟨?_, ?_, by simp [start]⟩
  · have := congrArg (List.map (·.1)) (baseItems_sig base 0)
    rw [List.map_map, numbered_fst] at this
    have e1 : ((fun p : Nat × Nat => p.1) ∘ sig) = fun x : Item => x.id := rfl
    rw [e1] at this
    simp only [start, this, List.range_eq_range']
    exact .refl _
  · intro x hx
    simp [start, baseItems_alive base 0 x hx]

/-- **每個打過的字剛好一格。** 任何歷史、任何合乎因果的先後（放得下的那些）：格子的號碼沒有重複，格子裡的字和「底稿加上所有打過的字」一個不多、一個不少。 -/
theorem every_char_once (base : List Nat) (es : List Edit) (w : Walker) (h : runAll (start base) es = some w) :
    (w.items.map (·.id)).Nodup ∧ (w.items.map (·.ch)).Perm (base ++ typed es) := by
  obtain ⟨i, p⟩ := runAll_inv es _ _ (start_inv base) h
  refine ⟨i.ids.nodup_iff.mpr List.nodup_range, ?_⟩
  have := p.map (·.2)
  simp only [start, List.map_append, List.map_map, numbered_snd] at this
  have e1 : ((fun p : Nat × Nat => p.2) ∘ sig) = fun x : Item => x.ch := rfl
  rw [e1] at this
  have e2 : (baseItems 0 base).map (fun x => x.ch) = base := by
    have := congrArg (List.map (·.2)) (baseItems_sig base 0)
    rwa [List.map_map, numbered_snd, e1] at this
  rwa [e2] at this

/-- **結果裡沒有的，正是被刪過的。** 一格不在結果裡，若且唯若某一筆記著刪過它。和上一條合起來：打過而沒被刪的字剛好出現一次。 -/
theorem in_text_iff_not_deleted (base : List Nat) (es : List Edit) (w : Walker) (h : runAll (start base) es = some w)
    (x : Item) (hx : x ∈ w.items) : x.deleted = false ↔ ¬ ∃ r ∈ w.done, x.id ∈ r.deleted := by
  have i := (runAll_inv es _ _ (start_inv base) h).1
  rw [← i.dead x hx]
  simp

theorem runAll_kept : ∀ (es : List Edit) (w w' : Walker), runAll w es = some w' →
    ∀ y ∈ w.items, ∃ x ∈ w'.items, x.id = y.id ∧ x.ch = y.ch ∧ (y.deleted = true → x.deleted = true)
  | [], w, w', h, y, hy => by simp [runAll] at h; subst h; exact ⟨y, hy, rfl, rfl, id⟩
  | e :: es, w, w', h, y, hy => by
    simp only [runAll] at h
    split at h
    · rename_i w₁ h₁
      obtain ⟨_, _, _, _, m⟩ := add_moves w w₁ e h₁
      obtain ⟨x, hx, a, b, c⟩ := m.kept y hy
      obtain ⟨z, hz, a', b', c'⟩ := runAll_kept es w₁ w' h x hx
      exact ⟨z, hz, a'.trans a, b'.trans b, fun q => c' (c q)⟩
    · simp at h

/-- **刪掉的不會回來。** 一格一旦被刪，之後不管再收到什麼（包括另一個人刪同一個字、或在它旁邊打字），它都還是刪掉的，而且沒有第二格。 -/
theorem deleted_stays (base : List Nat) (es more : List Edit) (w w' : Walker)
    (h : runAll (start base) es = some w) (h' : runAll w more = some w')
    (y : Item) (hy : y ∈ w.items) (hd : y.deleted = true) :
    ∀ x ∈ w'.items, x.id = y.id → x.deleted = true := by
  intro x hx e
  have i := (runAll_inv es _ _ (start_inv base) h).1
  have i' := (runAll_inv more _ _ i h').1
  obtain ⟨z, hz, a, _, c⟩ := runAll_kept more w w' h' y hy
  rw [eq_of_id (i'.ids.nodup_iff.mpr List.nodup_range) hx hz (e.trans a.symm)]
  exact c hd

end Onden.Replay
