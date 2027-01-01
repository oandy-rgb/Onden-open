/-
先後不影響字（README「重播」），**只證一種情形**：每一筆都直接做在同一份底稿上、只有一項（插一段、刪一段或換掉一段）。
做法：證走訪的結果等於一個不看先後的式子——底稿的每個縫裡，插在那裡的段照身分由小到大排，刪掉的是各筆範圍的聯集。
某一邊連續打好幾筆的分岔歷史不在這裡（要證插入掃描等於固定的樹狀順序）。
-/
import Onden.ReplayLaws

namespace Onden.Replay

/-! ### 不看先後的式子 -/

/-- 照身分由小到大放進去。 -/
def insKey (a : Key × List Nat) : List (Key × List Nat) → List (Key × List Nat)
  | [] => [a]
  | x :: l => if klt a.1 x.1 then a :: x :: l else x :: insKey a l

/-- 把號碼在 `[a, b)` 的底稿字記成刪掉。 -/
def mark (a b : Nat) : Nat → List (Nat × Bool) → List (Nat × Bool)
  | _, [] => []
  | j, p :: ps => (p.1, p.2 || decide (a ≤ j ∧ j < b)) :: mark a b (j + 1) ps

structure Spec where
  gaps : Nat → List (Key × List Nat)
  base : List (Nat × Bool)

def specOp (k : Key) (op : Op) (s : Spec) : Spec :=
  ⟨if op.ins = [] then s.gaps else fun j => if j = op.pos then insKey (k, op.ins) (s.gaps j) else s.gaps j,
   mark op.pos (op.pos + op.del) 0 s.base⟩

def specEdit (s : Spec) (e : Edit) : Spec := e.ops.foldl (fun s op => specOp e.key op s) s

def specStart (base : List Nat) : Spec := ⟨fun _ => [], base.map fun c => (c, false)⟩

def specText (g : Nat → List (Key × List Nat)) : Nat → List (Nat × Bool) → List Nat
  | j, [] => (g j).flatMap (·.2)
  | j, (c, d) :: bs => (g j).flatMap (·.2) ++ (if d then [] else [c]) ++ specText g (j + 1) bs

/-- 每一筆都直接做在底稿上，只有一項，放得下。 -/
def SameBase (base : List Nat) (e : Edit) : Prop :=
  e.parents = [] ∧ ∃ op, e.ops = [op] ∧ op.pos + op.del ≤ base.length

/-! ### 式子和先後無關 -/

theorem klt_trans {a b c : Key} (h : klt a b = true) (k : klt b c = true) : klt a c = true := by
  simp only [klt, decide_eq_true_eq] at *
  omega

theorem klt_asymm {a b : Key} (h : klt a b = true) : klt b a = false := by
  simp only [klt, decide_eq_true_eq, decide_eq_false_iff_not] at *
  omega

theorem klt_total {a b : Key} (h : a ≠ b) : klt a b = true ∨ klt b a = true := by
  obtain ⟨a1, a2, a3⟩ := a
  obtain ⟨b1, b2, b3⟩ := b
  simp only [ne_eq, Prod.mk.injEq] at h
  simp only [klt, decide_eq_true_eq]
  omega

theorem klt_le_trans {x a b : Key} (h : klt a x = false) (k : klt a b = true) : klt b x = false := by
  obtain ⟨a1, a2, a3⟩ := a
  obtain ⟨b1, b2, b3⟩ := b
  obtain ⟨x1, x2, x3⟩ := x
  simp only [klt, decide_eq_true_eq, decide_eq_false_iff_not] at *
  omega

theorem insKey_comm_lt (a b : Key × List Nat) (hab : klt a.1 b.1 = true) :
    ∀ l, insKey a (insKey b l) = insKey b (insKey a l)
  | [] => by simp [insKey, hab, klt_asymm hab]
  | x :: l => by
    have ih := insKey_comm_lt a b hab l
    cases hax : klt a.1 x.1 <;> cases hbx : klt b.1 x.1
    · simp [insKey, hax, hbx, ih]
    · rw [klt_le_trans hax hab] at hbx
      cases hbx
    · simp [insKey, hax, hbx, klt_asymm hab]
    · simp [insKey, hax, hbx, hab, klt_asymm hab]

theorem insKey_comm (a b : Key × List Nat) (h : a.1 ≠ b.1) (l : List (Key × List Nat)) :
    insKey a (insKey b l) = insKey b (insKey a l) := by
  rcases klt_total h with h | h
  · exact insKey_comm_lt a b h l
  · exact (insKey_comm_lt b a h l).symm

theorem mark_comm (a b c d : Nat) : ∀ (j : Nat) (l : List (Nat × Bool)), mark a b j (mark c d j l) = mark c d j (mark a b j l)
  | _, [] => rfl
  | j, p :: ps => by
    simp only [mark, mark_comm a b c d (j + 1) ps]
    rw [Bool.or_assoc, Bool.or_assoc, Bool.or_comm (decide _)]

theorem specOp_comm (k k' : Key) (h : k ≠ k') (op op' : Op) (s : Spec) :
    specOp k op (specOp k' op' s) = specOp k' op' (specOp k op s) := by
  simp only [specOp, Spec.mk.injEq]
  refine ⟨?_, mark_comm _ _ _ _ _ _⟩
  by_cases h1 : op.ins = [] <;> by_cases h2 : op'.ins = [] <;> simp only [h1, h2, ↓reduceIte]
  funext j
  by_cases p : j = op.pos <;> by_cases q : j = op'.pos <;> simp only [p, q, ↓reduceIte]
  · rw [show op'.pos = op.pos from q ▸ p, if_pos rfl]
    simp only [↓reduceIte]
    exact insKey_comm _ _ h _
  · rw [if_neg (fun e => q (p.trans e)), if_neg (fun e => q (p.trans e))]
  · rw [if_neg (fun e => p (q.trans e)), if_neg (fun e => p (q.trans e))]

theorem foldl_perm {β : Type} (f : β → Edit → β) (P : Edit → Prop)
    (comm : ∀ s x y, P x → P y → x.key ≠ y.key → f (f s x) y = f (f s y) x)
    {l₁ l₂ : List Edit} (h : l₁.Perm l₂) (hP : ∀ e ∈ l₁, P e) (nd : (l₁.map (·.key)).Nodup) (s : β) :
    l₁.foldl f s = l₂.foldl f s := by
  induction h generalizing s with
  | nil => rfl
  | cons x _ ih =>
    simp only [List.map_cons, List.nodup_cons] at nd
    exact ih (fun e he => hP e (List.mem_cons_of_mem _ he)) nd.2 _
  | swap x y l =>
    simp only [List.map_cons, List.nodup_cons, List.mem_cons, not_or] at nd
    simp only [List.foldl_cons]
    rw [comm s y x (hP _ (by simp)) (hP _ (by simp)) nd.1.1]
  | trans h₁ _ ih₁ ih₂ =>
    rw [ih₁ hP nd s]
    exact ih₂ (fun e he => hP e (h₁.mem_iff.mpr he)) ((h₁.map _).nodup_iff.mp nd) s

theorem specEdits_perm (base : List Nat) {l₁ l₂ : List Edit} (h : l₁.Perm l₂) (ok : ∀ e ∈ l₁, SameBase base e)
    (nd : (l₁.map (·.key)).Nodup) (s : Spec) : l₁.foldl specEdit s = l₂.foldl specEdit s := by
  refine foldl_perm specEdit (SameBase base) ?_ h ok nd s
  intro s x y ⟨_, ox, hx, _⟩ ⟨_, oy, hy, _⟩ ne
  simp only [specEdit, hx, hy, List.foldl_cons, List.foldl_nil]
  exact specOp_comm _ _ (Ne.symm ne) _ _ _

/-! ### 走訪器照這個式子 -/

structure Run where
  key : Key
  first : Nat
  cs : List Nat

def insR (a : Run) : List Run → List Run
  | [] => [a]
  | x :: l => if klt a.key x.key then a :: x :: l else x :: insR a l

/-- 底稿的一格：字、刪過沒有、`state`。 -/
abbrev Base := Nat × Bool × Int

def leftOf : Nat → Option Nat
  | 0 => none
  | j + 1 => some j

def rightOf (n j : Nat) : Option Nat := if j < n then some j else none

def runItems (n j : Nat) (r : Run) : List Item := run r.first (leftOf j) (rightOf n j) (-1) r.cs
def gapItems (n j : Nat) (rs : List Run) : List Item := rs.flatMap (runItems n j)
def baseItem (j : Nat) (b : Base) : Item := ⟨j, b.1, none, none, b.2.2, b.2.1⟩

/-- 前 `bs.length` 個縫與底稿字。 -/
def pref (n : Nat) (G : Nat → List Run) : Nat → List Base → List Item
  | _, [] => []
  | j, b :: bs => gapItems n j (G j) ++ baseItem j b :: pref n G (j + 1) bs

def build (n : Nat) (G : Nat → List Run) : Nat → List Base → List Item
  | j, [] => gapItems n j (G j)
  | j, b :: bs => gapItems n j (G j) ++ baseItem j b :: build n G (j + 1) bs

theorem build_append (n : Nat) (G : Nat → List Run) : ∀ (a b : List Base) (j : Nat), build n G j (a ++ b) = pref n G j a ++ build n G (j + a.length) b
  | [], b, j => by simp [pref]
  | x :: a, b, j => by
    simp only [List.cons_append, build, pref, build_append n G a b, List.append_assoc, List.length_cons]
    rw [show j + 1 + a.length = j + (a.length + 1) by omega]

theorem run_state : ∀ (cs : List Nat) (first : Nat) ol orr s, ∀ x ∈ run first ol orr s cs, x.state = s
  | [], _, _, _, _ => by simp [run]
  | c :: cs, first, ol, orr, s => by
    intro x hx
    simp only [run, List.mem_cons] at hx
    rcases hx with rfl | hx
    · rfl
    · exact run_state cs _ _ _ _ x hx

theorem gap_state (n j : Nat) (rs : List Run) : ∀ x ∈ gapItems n j rs, x.state = -1 := by
  intro x hx
  obtain ⟨r, _, h⟩ := List.mem_flatMap.mp hx
  exact run_state _ _ _ _ _ x h

theorem pref_visible (n : Nat) (G : Nat → List Run) : ∀ (bs : List Base) (j : Nat), (∀ b ∈ bs, b.2.2 = 0) →
    (pref n G j bs).countP (fun x => decide (x.state = 0)) = bs.length
  | [], _, _ => rfl
  | b :: bs, j, h => by
    have hg : (gapItems n j (G j)).countP (fun x => decide (x.state = 0)) = 0 := by
      rw [List.countP_eq_zero]
      intro x hx
      simp [gap_state n j _ x hx]
    have hb : b.2.2 = 0 := h b (by simp)
    simp [pref, List.countP_append, hg, baseItem, hb,
      pref_visible n G bs (j + 1) (fun c hc => h c (List.mem_cons_of_mem _ hc))]

theorem pref_last (n : Nat) (G : Nat → List Run) : ∀ (bs : List Base) (j : Nat), bs ≠ [] →
    ∃ b ∈ bs, (pref n G j bs).getLast? = some (baseItem (j + bs.length - 1) b)
  | [], _, h => absurd rfl h
  | [b], j, _ => ⟨b, by simp, by simp [pref]⟩
  | b :: c :: bs, j, _ => by
    obtain ⟨d, hd, h⟩ := pref_last n G (c :: bs) (j + 1) (by simp)
    refine ⟨d, List.mem_cons_of_mem _ hd, ?_⟩
    rw [show pref n G j (b :: c :: bs) = (gapItems n j (G j) ++ [baseItem j b]) ++ pref n G (j + 1) (c :: bs) by
      simp [pref], List.getLast?_append, h]
    simp only [Option.some_or, List.length_cons]
    rw [show j + 1 + (bs.length + 1) - 1 = j + (bs.length + 1 + 1) - 1 by omega]

theorem seek_exact : ∀ (pre suf : List Item), (pre = [] ∨ ∃ y, pre.getLast? = some y ∧ y.state = 0) →
    seek (pre.countP (fun x => decide (x.state = 0))) (pre ++ suf) = some (pre, suf)
  | [], suf, _ => by simp [seek]
  | x :: pre, suf, h => by
    have h' : pre = [] ∨ ∃ y, pre.getLast? = some y ∧ y.state = 0 := by
      cases pre with
      | nil => exact .inl rfl
      | cons z pre =>
        rcases h with h | ⟨y, hy, hs⟩
        · cases h
        · exact .inr ⟨y, by simpa [List.getLast?_cons_cons] using hy, hs⟩
    have pos : 0 < (x :: pre).countP (fun x => decide (x.state = 0)) := by
      rcases h with h | ⟨y, hy, hs⟩
      · cases h
      · exact List.countP_pos_iff.mpr ⟨y, List.mem_of_getLast? hy, by simp [hs]⟩
    have ih := seek_exact pre suf h'
    by_cases hx : x.state = 0
    · simp only [List.countP_cons, hx, decide_true, ↓reduceIte, List.cons_append, seek, ih]
    · have e : (x :: pre).countP (fun x => decide (x.state = 0)) = pre.countP (fun x => decide (x.state = 0)) := by
        simp [hx]
      rw [e] at pos ⊢
      obtain ⟨m, hm⟩ : ∃ m, pre.countP (fun x => decide (x.state = 0)) = m + 1 := ⟨_, (Nat.succ_pred_eq_of_pos pos).symm⟩
      rw [hm] at ih ⊢
      simp only [List.cons_append, seek, hx, ↓reduceIte, ih]

theorem seek_pref (n : Nat) (G : Nat → List Run) (bs : List Base) (h : ∀ b ∈ bs, b.2.2 = 0) (suf : List Item) :
    seek bs.length (pref n G 0 bs ++ suf) = some (pref n G 0 bs, suf) := by
  have := seek_exact (pref n G 0 bs) suf (by
    cases bs with
    | nil => exact .inl rfl
    | cons b bs =>
      obtain ⟨c, hc, e⟩ := pref_last n G (b :: bs) 0 (by simp)
      exact .inr ⟨_, e, by simpa [baseItem] using h c hc⟩)
  rwa [pref_visible n G bs 0 h] at this

theorem killFirst_skip : ∀ (a : List Item) (x : Item) (b : List Item), (∀ y ∈ a, y.state ≠ 0) → x.state = 0 →
    killFirst (a ++ x :: b) = some (a ++ { x with state := 1, deleted := true } :: b, x.id)
  | [], x, b, _, hx => by simp [killFirst, hx]
  | y :: a, x, b, h, hx => by
    have hy : y.state ≠ 0 := h y (by simp)
    simp only [List.cons_append, killFirst, hy, ↓reduceIte,
      killFirst_skip a x b (fun z hz => h z (List.mem_cons_of_mem _ hz)) hx]

theorem pref_not_visible (n : Nat) (G : Nat → List Run) : ∀ (bs : List Base) (j : Nat), (∀ b ∈ bs, b.2.2 ≠ 0) →
    ∀ y ∈ pref n G j bs, y.state ≠ 0
  | [], _, _ => by simp [pref]
  | b :: bs, j, h => by
    intro y hy
    simp only [pref, List.mem_append, List.mem_cons] at hy
    rcases hy with hy | rfl | hy
    · simp [gap_state n j _ y hy]
    · exact h b (by simp)
    · exact pref_not_visible n G bs (j + 1) (fun c hc => h c (List.mem_cons_of_mem _ hc)) y hy

def kill (b : Base) : Base := (b.1, true, 1)

theorem removeAt_build (n : Nat) (G : Nat → List Run) (L M R : List Base) (b : Base)
    (hL : ∀ x ∈ L, x.2.2 = 0) (hM : ∀ x ∈ M, x.2.2 ≠ 0) (hb : b.2.2 = 0) :
    removeAt L.length (build n G 0 (L ++ M ++ b :: R)) = some (build n G 0 (L ++ M ++ kill b :: R), L.length + M.length) := by
  have split : ∀ c : Base, build n G 0 (L ++ M ++ c :: R) =
      pref n G 0 L ++ ((pref n G L.length M ++ gapItems n (L.length + M.length) (G (L.length + M.length))) ++
        baseItem (L.length + M.length) c :: build n G (L.length + M.length + 1) R) := by
    intro c
    rw [List.append_assoc, build_append, build_append]
    simp [build]
  unfold removeAt
  rw [split b, split (kill b), seek_pref n G L hL]
  simp only
  rw [killFirst_skip]
  · rfl
  · intro y hy
    rcases List.mem_append.mp hy with hy | hy
    · exact pref_not_visible n G M _ hM y hy
    · simp [gap_state _ _ _ y hy]
  · exact hb

theorem remove_build (n : Nat) (G : Nat → List Run) (L R : List Base) (hL : ∀ x ∈ L, x.2.2 = 0) :
    ∀ (Q M : List Base), (∀ x ∈ M, x.2.2 ≠ 0) → (∀ x ∈ Q, x.2.2 = 0) →
      remove L.length Q.length (build n G 0 (L ++ M ++ Q ++ R)) =
        some (build n G 0 (L ++ M ++ Q.map kill ++ R), List.range' (L.length + M.length) Q.length)
  | [], M, _, _ => by simp [remove]
  | b :: Q, M, hM, hQ => by
    have step := removeAt_build n G L M (Q ++ R) b hL hM (hQ b (by simp))
    have ih := remove_build n G L R hL Q (M ++ [kill b])
      (by
        intro x hx
        rcases List.mem_append.mp hx with hx | hx
        · exact hM x hx
        · rw [List.mem_singleton.mp hx]
          simp [kill])
      (fun x hx => hQ x (List.mem_cons_of_mem _ hx))
    have e1 : L ++ M ++ (b :: Q) ++ R = L ++ M ++ b :: (Q ++ R) := by simp
    have e2 : L ++ M ++ kill b :: (Q ++ R) = L ++ (M ++ [kill b]) ++ Q ++ R := by simp
    have e3 : L ++ (M ++ [kill b]) ++ Q.map kill ++ R = L ++ M ++ (b :: Q).map kill ++ R := by simp
    simp only [List.length_cons, remove, e1, step, e2, ih, e3]
    simp [List.range'_succ, Nat.add_assoc]

/-- 一段的後面那些字：左原點是段裡的前一個字，位置在插入點右邊，掃描跟著前一個走。 -/
theorem scan_tail (L : List Item) (left right : Int) (before : Nat → Bool) (orr : Option Nat) (rest : List Item) :
    ∀ (cs : List Nat) (prev seen : Nat), (∀ i ∈ List.range' prev cs.length, left < posOf L (-1) (some i)) →
      scan L left right before (run (prev + 1) (some prev) orr (-1) cs ++ rest) seen seen false =
        scan L left right before rest (seen + cs.length) (seen + cs.length) false
  | [], _, _, _ => by simp [run]
  | c :: cs, prev, seen, h => by
    have hp := h prev (by simp [List.range'_succ])
    have ih := scan_tail L left right before orr rest cs (prev + 1) (seen + 1) (by
      intro i hi
      exact h i (by rw [List.length_cons, List.range'_succ]; exact List.mem_cons_of_mem _ hi))
    have n1 : ¬ posOf L (-1) (some prev) < left := by omega
    have n2 : posOf L (-1) (some prev) ≠ left := by omega
    simp only [run, List.cons_append, scan, ne_eq, not_true_eq_false, ↓reduceIte, n1, n2, false_and, Bool.false_eq_true]
    rw [ih, List.length_cons, show seen + 1 + cs.length = seen + (cs.length + 1) by omega]

theorem run_length : ∀ (cs : List Nat) (first : Nat) ol orr s, (run first ol orr s cs).length = cs.length
  | [], _, _, _, _ => rfl
  | c :: cs, first, ol, orr, s => by simp [run, run_length cs]

/-- 縫裡的段照身分排好時，掃描剛好跳過身分比新的小的那幾段。 -/
theorem scan_gap (L : List Item) (ol orr : Option Nat) (before : Nat → Bool) (cur : Key) (rest : List Item)
    (hrest : ∀ x, rest.head? = some x → x.state ≠ -1) :
    ∀ (rs : List Run) (seen : Nat),
      (∀ r ∈ rs, r.cs ≠ [] ∧ before r.first = klt cur r.key ∧
        ∀ i ∈ List.range' r.first (r.cs.length - 1), posOf L (-1) ol < posOf L (-1) (some i)) →
      scan L (posOf L (-1) ol) (posOf L L.length orr) before
          (rs.flatMap (fun r => run r.first ol orr (-1) r.cs) ++ rest) seen seen false =
        seen + ((rs.takeWhile (fun r => !klt cur r.key)).flatMap (fun r => run r.first ol orr (-1) r.cs)).length
  | [], seen, _ => by
    cases rest with
    | nil => simp [scan]
    | cons x rest =>
      have := hrest x rfl
      simp [scan, this]
  | r :: rs, seen, h => by
    obtain ⟨hne, hb, htail⟩ := h r (by simp)
    obtain ⟨c, cs, hc⟩ : ∃ c cs, r.cs = c :: cs := by
      cases e : r.cs with
      | nil => exact absurd e hne
      | cons c cs => exact ⟨c, cs, rfl⟩
    have ih := scan_gap L ol orr before cur rest hrest rs (seen + (c :: cs).length)
      (fun r hr => h r (List.mem_cons_of_mem _ hr))
    cases hk : klt cur r.key
    · have e : (r :: rs).flatMap (fun r => run r.first ol orr (-1) r.cs) ++ rest =
          ⟨r.first, c, ol, orr, -1, false⟩ :: (run (r.first + 1) (some r.first) orr (-1) cs ++
            (rs.flatMap (fun r => run r.first ol orr (-1) r.cs) ++ rest)) := by
        simp [hc, run]
      rw [e]
      simp only [scan, ne_eq, not_true_eq_false, ↓reduceIte, Int.lt_irrefl, hb, hk, Bool.false_eq_true, and_false,
        decide_false]
      rw [scan_tail L _ _ before orr _ cs r.first (seen + 1) (by
        intro i hi
        exact htail i (by rw [hc]; simpa using hi))]
      rw [show seen + 1 + cs.length = seen + (c :: cs).length by simp; omega, ih]
      simp [hk, List.takeWhile_cons, hc, run_length, Nat.add_assoc]
    · simp [hc, run, scan, hb, hk]

/-! ### 一步 -/

def runsOf (G : Nat → List Run) : Nat → List (Key × List Nat) := fun j => (G j).map fun r => (r.key, r.cs)
def flags (bs : List Base) : List (Nat × Bool) := bs.map fun b => (b.1, b.2.1)
def specOf (G : Nat → List Run) (bs : List Base) : Spec := ⟨runsOf G, flags bs⟩

/-- 走訪器退回底稿版本時的樣子：縫 `G`、底稿字 `bs`；`seen` 是收過的身分。 -/
structure Good (n : Nat) (w : Walker) (seen : List Key) (G : Nat → List Run) (bs : List Base) : Prop where
  inv : Inv w
  back : switchTo w [] = build n G 0 bs
  len : bs.length = n
  zero : ∀ b ∈ bs, b.2.2 = 0
  big : n ≤ w.next
  runs : ∀ j, ∀ r ∈ G j, r.cs ≠ [] ∧ n ≤ r.first ∧ r.first + r.cs.length ≤ w.next ∧ r.key ∈ seen ∧
    ∀ cur, keyOf w.done cur r.first = r.key
  old : ∀ r ∈ w.done, r.key ∈ seen

theorem closure_none : ∀ (done : List Rec), closure done [] = []
  | [] => rfl
  | r :: done => by simpa [closure] using closure_none done

theorem closure_out : ∀ (done : List Rec) (s : List Key), (∀ r ∈ done, r.key ∉ s) → closure done s = s
  | [], _, _ => rfl
  | r :: done, s, h => by
    have : s.contains r.key = false := by simpa using h r (by simp)
    simp only [closure, List.foldl_cons, this, Bool.false_eq_true, ↓reduceIte]
    exact closure_out done s (fun x hx => h x (List.mem_cons_of_mem _ hx))

theorem delta_zero (id : Nat) (a b : List Key) : ∀ (done : List Rec) (z : Int),
    (∀ r ∈ done, r.key ∉ a ∧ r.key ∉ b) →
    done.foldl (fun n r => n + ((if b.contains r.key then 1 else 0) - (if a.contains r.key then 1 else 0))
      * ((r.inserted.count id + r.deleted.count id : Nat) : Int)) z = z
  | [], _, _ => rfl
  | r :: done, z, h => by
    have ha : a.contains r.key = false := by simpa using (h r (by simp)).1
    have hb : b.contains r.key = false := by simpa using (h r (by simp)).2
    simp only [List.foldl_cons, ha, hb, Bool.false_eq_true, ↓reduceIte, Int.sub_self, Int.zero_mul, Int.add_zero]
    exact delta_zero id a b done z (fun x hx => h x (List.mem_cons_of_mem _ hx))

/-- 剛做完一筆（父代是底稿）之後退回底稿版本：只有它插的、刪的字要扣回來。 -/
theorem back_of_last (items : List Item) (next : Nat) (done : List Rec) (k : Key) (ins del : List Nat)
    (h : ∀ r ∈ done, r.key ≠ k) :
    switchTo ⟨items, next, ⟨k, [], ins, del⟩ :: done, [k]⟩ [] =
      items.map fun x => { x with state := x.state - ((ins.count x.id + del.count x.id : Nat) : Int) } := by
  have hout : ∀ r ∈ done, r.key ∉ [k] := fun r hr => by simpa using h r hr
  have ha : closure (⟨k, [], ins, del⟩ :: done) [k] = [k] := by
    have : closure (⟨k, [], ins, del⟩ :: done) [k] = closure done [k] := by simp [closure]
    rw [this, closure_out done [k] hout]
  simp only [switchTo, ha, closure_none]
  apply List.map_congr_left
  intro x _
  have : delta (⟨k, [], ins, del⟩ :: done) [k] [] x.id = -((ins.count x.id + del.count x.id : Nat) : Int) := by
    unfold delta
    rw [List.foldl_cons, delta_zero x.id [k] [] done _ (fun r hr => ⟨hout r hr, by simp⟩)]
    simp
  rw [this, Int.sub_eq_add_neg]

def back1 (ins del : List Nat) (x : Item) : Item := { x with state := x.state - ((ins.count x.id + del.count x.id : Nat) : Int) }

theorem map_id_on (f : Item → Item) (l : List Item) (h : ∀ x ∈ l, f x = x) : l.map f = l := by
  induction l with
  | nil => rfl
  | cons a l ih => rw [List.map_cons, h a (by simp), ih (fun x hx => h x (List.mem_cons_of_mem _ hx))]

theorem back1_other (ins del : List Nat) (x : Item) (h1 : x.id ∉ ins) (h2 : x.id ∉ del) : back1 ins del x = x := by
  simp [back1, List.count_eq_zero.mpr h1, List.count_eq_zero.mpr h2]

theorem run_ids (cs : List Nat) (first : Nat) (ol orr : Option Nat) (s : Int) :
    ∀ x ∈ run first ol orr s cs, first ≤ x.id ∧ x.id < first + cs.length := by
  intro x hx
  have : x.id ∈ (numbered first cs).map (·.1) := by
    rw [← run_sig cs first ol orr s, List.map_map]
    exact List.mem_map.mpr ⟨x, hx, rfl⟩
  rw [numbered_fst] at this
  simpa using this

/-- 新插的一段扣回「還沒插入」。 -/
theorem back1_new (del : List Nat) (n : Nat) (hd : ∀ i ∈ del, i < n) :
    ∀ (cs : List Nat) (first : Nat) (ol orr : Option Nat) (ins : List Nat), n ≤ first →
      (∀ i ∈ List.range' first cs.length, ins.count i = 1) →
      (run first ol orr 0 cs).map (back1 ins del) = run first ol orr (-1) cs
  | [], _, _, _, _, _, _ => rfl
  | c :: cs, first, ol, orr, ins, hn, h => by
    have h1 := h first (by simp [List.range'_succ])
    have h2 : del.count first = 0 := List.count_eq_zero.mpr (fun m => by have := hd _ m; omega)
    have ih := back1_new del n hd cs (first + 1) (some first) orr ins (by omega) (by
      intro i hi
      exact h i (by rw [List.length_cons, List.range'_succ]; exact List.mem_cons_of_mem _ hi))
    simp [run, back1, h1, h2, ← ih]

theorem count_range'_one (i : Nat) : ∀ (k a : Nat), i ∈ List.range' a k → (List.range' a k).count i = 1
  | 0, _, h => by simp at h
  | k + 1, a, h => by
    rw [List.range'_succ] at h ⊢
    rcases List.mem_cons.mp h with rfl | h
    · have : (List.range' (i + 1) k).count i = 0 := List.count_eq_zero.mpr (fun m => by
        have : i + 1 ≤ i ∧ i < i + 1 + k := by simpa using m
        omega)
      simp [this]
    · have hi : a + 1 ≤ i ∧ i < a + 1 + k := by simpa using h
      have ne : (a == i) = false := by simp; omega
      simp [List.count_cons, ne, count_range'_one i k (a + 1) h]

theorem back1_gap (n : Nat) (G : Nat → List Run) (ins del : List Nat) (next : Nat) (j : Nat)
    (hr : ∀ r ∈ G j, n ≤ r.first ∧ r.first + r.cs.length ≤ next)
    (hi : ∀ i ∈ ins, next ≤ i) (hd : ∀ i ∈ del, i < n) :
    (gapItems n j (G j)).map (back1 ins del) = gapItems n j (G j) := by
  apply map_id_on
  intro x hx
  obtain ⟨r, hm, hx⟩ := List.mem_flatMap.mp hx
  obtain ⟨a, b⟩ := run_ids _ _ _ _ _ x hx
  obtain ⟨c, d⟩ := hr r hm
  exact back1_other _ _ _ (fun m => by have := hi _ m; omega) (fun m => by have := hd _ m; omega)

def markB (a b : Nat) : Nat → List Base → List Base
  | _, [] => []
  | j, c :: cs => (c.1, c.2.1 || decide (a ≤ j ∧ j < b), c.2.2) :: markB a b (j + 1) cs

theorem flags_markB (a b : Nat) : ∀ (j : Nat) (bs : List Base), flags (markB a b j bs) = mark a b j (flags bs)
  | _, [] => rfl
  | j, c :: cs => by
    have := flags_markB a b (j + 1) cs
    simp only [flags] at this
    simp [markB, mark, flags, this]

theorem markB_length (a b : Nat) : ∀ (j : Nat) (bs : List Base), (markB a b j bs).length = bs.length
  | _, [] => rfl
  | j, _ :: cs => by simp [markB, markB_length a b (j + 1) cs]

theorem markB_zero (a b : Nat) : ∀ (j : Nat) (bs : List Base), (∀ x ∈ bs, x.2.2 = 0) → ∀ x ∈ markB a b j bs, x.2.2 = 0
  | _, [], _ => by simp [markB]
  | j, c :: cs, h => by
    intro x hx
    rcases List.mem_cons.mp hx with rfl | hx
    · exact h c (by simp)
    · exact markB_zero a b (j + 1) cs (fun y hy => h y (List.mem_cons_of_mem _ hy)) x hx

theorem markB_append (a b : Nat) : ∀ (l r : List Base) (j : Nat), markB a b j (l ++ r) = markB a b j l ++ markB a b (j + l.length) r
  | [], r, j => by simp [markB]
  | c :: l, r, j => by
    simp only [List.cons_append, markB, markB_append a b l, List.length_cons]
    rw [show j + 1 + l.length = j + (l.length + 1) by omega]

theorem markB_outside (a b : Nat) : ∀ (l : List Base) (j : Nat), (j + l.length ≤ a ∨ b ≤ j) → markB a b j l = l
  | [], _, _ => rfl
  | c :: l, j, h => by
    have hf : decide (a ≤ j ∧ j < b) = false := by
      simp only [List.length_cons] at h
      simp; omega
    simp only [markB, hf, Bool.or_false]
    rw [markB_outside a b l (j + 1) (by simp only [List.length_cons] at h; omega)]

theorem markB_inside (a b : Nat) : ∀ (l : List Base) (j : Nat), a ≤ j → j + l.length ≤ b →
    markB a b j l = l.map fun c => (c.1, true, c.2.2)
  | [], _, _, _ => rfl
  | c :: l, j, ha, hb => by
    have ht : decide (a ≤ j ∧ j < b) = true := by
      simp only [List.length_cons] at hb
      simp; omega
    simp only [markB, ht, Bool.or_true, List.map_cons]
    rw [markB_inside a b l (j + 1) (by omega) (by simp only [List.length_cons] at hb; omega)]

/-- 扣回刪除：被這一筆刪過的底稿字回到看得到、仍記著刪掉。 -/
theorem back1_kill (n : Nat) (G : Nat → List Run) (ins del : List Nat) (hi : ∀ i ∈ ins, n ≤ i)
    (hr : ∀ j, ∀ r ∈ G j, n ≤ r.first)
    (hg : ∀ j, (gapItems n j (G j)).map (back1 ins del) = gapItems n j (G j)) :
    ∀ (Q : List Base) (j : Nat), j + Q.length ≤ n → (∀ i ∈ List.range' j Q.length, del.count i = 1) →
      (pref n G j (Q.map kill)).map (back1 ins del) = pref n G j (Q.map fun c => (c.1, true, 0))
  | [], _, _, _ => rfl
  | c :: Q, j, hj, h => by
    simp only [List.length_cons] at hj
    have h1 := h j (by simp [List.range'_succ])
    have h2 : ins.count j = 0 := List.count_eq_zero.mpr (fun m => by have := hi _ m; omega)
    have ih := back1_kill n G ins del hi hr hg Q (j + 1) (by omega) (by
      intro i hm
      exact h i (by rw [List.length_cons, List.range'_succ]; exact List.mem_cons_of_mem _ hm))
    simp [pref, hg j, baseItem, kill, back1, h1, h2]
    simpa [back1, kill] using ih

theorem back1_base (n : Nat) (G : Nat → List Run) (ins del : List Nat) (next : Nat)
    (hg : ∀ j, (gapItems n j (G j)).map (back1 ins del) = gapItems n j (G j)) :
    ∀ (bs : List Base) (j : Nat), (∀ i ∈ List.range' j bs.length, i ∉ ins ∧ i ∉ del) →
      (pref n G j bs).map (back1 ins del) = pref n G j bs ∧ (build n G j bs).map (back1 ins del) = build n G j bs
  | [], j, _ => ⟨rfl, hg j⟩
  | b :: bs, j, h => by
    have h0 := h j (by simp [List.range'_succ])
    have e : back1 ins del (baseItem j b) = baseItem j b := back1_other _ _ _ h0.1 h0.2
    obtain ⟨p, q⟩ := back1_base n G ins del next hg bs (j + 1) (by
      intro i hm
      exact h i (by rw [List.length_cons, List.range'_succ]; exact List.mem_cons_of_mem _ hm))
    exact ⟨by simp [pref, hg j, e, p], by simp [build, hg j, e, q]⟩

/-- 掃描要找的那幾樣：插入點前後切開、左右原點、跳過幾個。 -/
theorem insert_build (n : Nat) (G : Nat → List Run) (done : List Rec) (cur : Key) (next : Nat) (cs : List Nat) (L : List Base) (R : List Base)
    (hL : ∀ x ∈ L, x.2.2 = 0) (hlen : L.length + R.length = n) (hR : ∀ x ∈ R, x.2.2 ≠ -1)
    (hnd : ((build n G 0 (L ++ R)).map (·.id)).Nodup)
    (hr : ∀ r ∈ G L.length, r.cs ≠ [] ∧ r.first + r.cs.length ≤ next ∧ r.key ≠ cur ∧ keyOf done cur r.first = r.key) :
    ∃ tail, build n G L.length R = gapItems n L.length (G L.length) ++ tail ∧
      insertAt done cur next L.length cs (build n G 0 (L ++ R)) =
        some (pref n G 0 L ++ gapItems n L.length ((G L.length).takeWhile fun r => !klt cur r.key)
          ++ run next (leftOf L.length) (rightOf n L.length) 0 cs
          ++ gapItems n L.length ((G L.length).dropWhile fun r => !klt cur r.key) ++ tail) := by
  have hbuild : build n G 0 (L ++ R) = pref n G 0 L ++ build n G L.length R := by
    rw [build_append, Nat.zero_add]
  obtain ⟨tail, htail, hfirst⟩ : ∃ tail, build n G L.length R = gapItems n L.length (G L.length) ++ tail ∧
      ((∀ x, tail.head? = some x → x.state ≠ -1) ∧
       ((gapItems n L.length (G L.length) ++ tail).find? (fun x => decide (x.state ≠ -1))).map (·.id) = rightOf n L.length) := by
    have hnone : (gapItems n L.length (G L.length)).find? (fun x => decide (x.state ≠ -1)) = none := by
      rw [List.find?_eq_none]
      intro x hx
      simp [gap_state _ _ _ x hx]
    cases R with
    | nil =>
      refine ⟨[], by simp [build], by simp, ?_⟩
      have : ¬ L.length < n := by simp at hlen; omega
      rw [List.append_nil, hnone]
      simp [rightOf, this]
    | cons b R =>
      have hb : b.2.2 ≠ -1 := hR b (by simp)
      have : L.length < n := by simp at hlen; omega
      refine ⟨_, by simp [build]; rfl, ?_, ?_⟩
      · intro x hx
        simp at hx
        subst hx
        exact hb
      · rw [List.find?_append, hnone]
        simp [baseItem, hb, rightOf, this]
  refine ⟨tail, htail, ?_⟩
  have hseek := seek_pref n G L hL (build n G L.length R)
  rw [← hbuild] at hseek
  have hol : ((pref n G 0 L).getLast?).map (·.id) = leftOf L.length := by
    cases L with
    | nil => rfl
    | cons b L =>
      obtain ⟨c, _, e⟩ := pref_last n G (b :: L) 0 (by simp)
      rw [e]
      simp [baseItem, leftOf]
  have hleft : posOf (build n G 0 (L ++ R)) (-1) (leftOf L.length) < ((pref n G 0 L).length : Int) := by
    cases L with
    | nil => simp [leftOf, posOf, pref]
    | cons b L =>
      obtain ⟨c, _, e⟩ := pref_last n G (b :: L) 0 (by simp)
      have hmem := List.mem_of_getLast? e
      have hex : ∃ x ∈ pref n G 0 (b :: L), (x.id == L.length) = true := ⟨_, hmem, by simp [baseItem]⟩
      have := List.findIdx_lt_length_of_exists (p := fun x : Item => x.id == L.length) hex
      have e2 : leftOf (b :: L).length = some L.length := rfl
      rw [e2]
      simp only [posOf, hbuild]
      rw [List.findIdx_append, if_pos this]
      exact_mod_cast this
  unfold insertAt
  rw [hseek]
  simp only [htail, hol]
  rw [(hfirst.2 : _ = rightOf n L.length)]
  have hscan := scan_gap (build n G 0 (L ++ R)) (leftOf L.length) (rightOf n L.length)
    (fun other => klt cur (keyOf done cur other) || (cur == keyOf done cur other && decide (next < other)))
    cur tail hfirst.1 (G L.length) 0 (by
      intro r hm
      obtain ⟨hne, hfit, hkey, hof⟩ := hr r hm
      refine ⟨hne, ?_, ?_⟩
      · have : (cur == r.key) = false := by simpa using Ne.symm hkey
        simp [hof, this]
      · intro i hi
        have hi' : r.first ≤ i ∧ i < r.first + (r.cs.length - 1) := by simpa using hi
        have hin : ∃ x ∈ gapItems n L.length (G L.length), x.id = i := by
          have : i ∈ (numbered r.first r.cs).map (·.1) := by
            rw [numbered_fst]
            simp; omega
          rw [← run_sig r.cs r.first (leftOf L.length) (rightOf n L.length) (-1), List.map_map] at this
          obtain ⟨x, hx, e⟩ := List.mem_map.mp this
          exact ⟨x, List.mem_flatMap.mpr ⟨r, hm, hx⟩, e⟩
        obtain ⟨x, hx, e⟩ := hin
        have hnot : ∀ y ∈ pref n G 0 L, (y.id == i) = false := by
          intro y hy
          rw [hbuild, htail, List.map_append, List.Nodup, List.pairwise_append] at hnd
          have := hnd.2.2 y.id (List.mem_map_of_mem hy) x.id
            (by rw [List.map_append]; exact List.mem_append_left _ (List.mem_map_of_mem hx))
          simpa [e] using this
        have hge : ((pref n G 0 L).length : Int) ≤ posOf (build n G 0 (L ++ R)) (-1) (some i) := by
          have : (pref n G 0 L).findIdx (fun x => x.id == i) = (pref n G 0 L).length :=
            List.findIdx_eq_length.mpr hnot
          simp only [posOf, hbuild]
          rw [List.findIdx_append, this, if_neg (Nat.lt_irrefl _)]
          omega
        omega)
  simp only [Nat.zero_add] at hscan
  rw [show (G L.length).flatMap (fun r => run r.first (leftOf L.length) (rightOf n L.length) (-1) r.cs)
      = gapItems n L.length (G L.length) from rfl] at hscan
  rw [hscan]
  have hsplit : gapItems n L.length (G L.length) =
      gapItems n L.length ((G L.length).takeWhile fun r => !klt cur r.key) ++
      gapItems n L.length ((G L.length).dropWhile fun r => !klt cur r.key) := by
    simp only [gapItems, ← List.flatMap_append, List.takeWhile_append_dropWhile]
  have hT : ((G L.length).takeWhile fun r => !klt cur r.key).flatMap
      (fun r => run r.first (leftOf L.length) (rightOf n L.length) (-1) r.cs)
      = gapItems n L.length ((G L.length).takeWhile fun r => !klt cur r.key) := rfl
  rw [hT]
  conv => lhs; arg 1; arg 1; arg 1; arg 2; arg 2; rw [hsplit, List.append_assoc]
  conv => lhs; arg 1; arg 2; arg 2; rw [hsplit, List.append_assoc]
  rw [List.take_left, List.drop_left]
  simp [List.append_assoc]

theorem insR_eq (a : Run) : ∀ l, insR a l = l.takeWhile (fun r => !klt a.key r.key) ++ a :: l.dropWhile (fun r => !klt a.key r.key)
  | [] => rfl
  | x :: l => by
    cases h : klt a.key x.key <;> simp [insR, h, insR_eq a l]

theorem runsOf_insR (a : Run) : ∀ l : List Run,
    (insR a l).map (fun r => (r.key, r.cs)) = insKey (a.key, a.cs) (l.map fun r => (r.key, r.cs))
  | [] => rfl
  | x :: l => by
    cases h : klt a.key x.key <;> simp [insR, insKey, h, runsOf_insR a l]

theorem mem_insR (a x : Run) (l : List Run) : x ∈ insR a l ↔ x = a ∨ x ∈ l := by
  rw [insR_eq]
  conv => rhs; rw [← List.takeWhile_append_dropWhile (p := fun r => !klt a.key r.key) (l := l)]
  simp only [List.mem_append, List.mem_cons]
  constructor
  · rintro (h | h | h) <;> simp [h]
  · rintro (h | h | h) <;> simp [h]

theorem three {α : Type} (l : List α) (p d : Nat) (h : p + d ≤ l.length) :
    ∃ a b c, l = a ++ b ++ c ∧ a.length = p ∧ b.length = d := by
  refine ⟨l.take p, (l.drop p).take d, (l.drop p).drop d, ?_, ?_, ?_⟩
  · rw [List.append_assoc, List.take_append_drop, List.take_append_drop]
  · simp; omega
  · simp; omega

theorem step (n : Nat) (w : Walker) (seen : List Key) (G : Nat → List Run) (bs : List Base) (e : Edit) (op : Op)
    (g : Good n w seen G bs) (hp : e.parents = []) (ho : e.ops = [op]) (hfit : op.pos + op.del ≤ n) (hnew : e.key ∉ seen) :
    ∃ w' G' bs', add w e = some w' ∧ Good n w' (e.key :: seen) G' bs' ∧ specOf G' bs' = specEdit (specOf G bs) e := by
  obtain ⟨L, Q, R, hbs, hL, hQ⟩ := three bs op.pos op.del (by rw [g.len]; exact hfit)
  have hz : ∀ x ∈ L ++ Q ++ R, x.2.2 = 0 := hbs ▸ g.zero
  have zL : ∀ x ∈ L, x.2.2 = 0 := fun x hx => hz x (by simp [hx])
  have zQ : ∀ x ∈ Q, x.2.2 = 0 := fun x hx => hz x (by simp [hx])
  have zR : ∀ x ∈ R, x.2.2 = 0 := fun x hx => hz x (by simp [hx])
  have hn : L.length + Q.length + R.length = n := by rw [← g.len, hbs]; simp; omega
  -- 刪
  have hrm : remove op.pos op.del (switchTo w e.parents) =
      some (build n G 0 (L ++ Q.map kill ++ R), List.range' op.pos op.del) := by
    rw [hp, g.back, hbs, ← hL, ← hQ]
    simpa using remove_build n G L R zL Q [] (by simp) zQ
  have hrmIds : ((build n G 0 (L ++ Q.map kill ++ R)).map (·.id)).Nodup := by
    have m := remove_moves _ _ _ _ _ hrm
    have := m.sigs.map (·.1)
    simp only [List.append_nil, List.map_map] at this
    have e1 : ((fun p : Nat × Nat => p.1) ∘ sig) = fun x : Item => x.id := rfl
    rw [e1] at this
    refine this.nodup_iff.mpr ?_
    have : ((switchTo w e.parents).map (·.id)) = w.items.map (·.id) := by
      simp [switchTo, List.map_map, Function.comp_def]
    rw [this]
    exact g.inv.ids.nodup_iff.mpr List.nodup_range
  have hne : ∀ r ∈ w.done, r.key ≠ e.key := fun r hr h => hnew (h ▸ g.old r hr)
  have hdel : ∀ i ∈ List.range' op.pos op.del, i < n := by
    intro i hi
    have : op.pos ≤ i ∧ i < op.pos + op.del := by simpa using hi
    omega
  have hcount : ∀ i ∈ List.range' L.length Q.length, (List.range' op.pos op.del).count i = 1 := by
    intro i hi
    rw [hL, hQ] at hi
    exact count_range'_one _ _ _ hi
  have hbsnew : markB op.pos (op.pos + op.del) 0 bs = L ++ Q.map (fun c => (c.1, true, 0)) ++ R := by
    rw [hbs, markB_append, markB_append, markB_outside _ _ L _ (by omega),
      markB_inside _ _ Q _ (by omega) (by omega), markB_outside _ _ R _ (by simp; omega)]
    congr 2
    apply List.map_congr_left
    intro c hc
    rw [zQ c hc]
  -- 扣回去之後，舊的東西不變、刪掉的字回到看得到
  have back : ∀ (ins : List Nat), (∀ i ∈ ins, w.next ≤ i) →
      (∀ j, (gapItems n j (G j)).map (back1 ins (List.range' op.pos op.del)) = gapItems n j (G j)) ∧
      (pref n G 0 L).map (back1 ins (List.range' op.pos op.del)) = pref n G 0 L ∧
      (pref n G L.length (Q.map kill)).map (back1 ins (List.range' op.pos op.del)) =
        pref n G L.length (Q.map fun c => (c.1, true, 0)) ∧
      (build n G (L.length + Q.length) R).map (back1 ins (List.range' op.pos op.del)) = build n G (L.length + Q.length) R := by
    intro ins hins
    have hbig : ∀ i ∈ ins, n ≤ i := fun i hi => Nat.le_trans g.big (hins i hi)
    have hg : ∀ j, (gapItems n j (G j)).map (back1 ins (List.range' op.pos op.del)) = gapItems n j (G j) :=
      fun j => back1_gap n G ins _ w.next j (fun r hr => ⟨(g.runs j r hr).2.1, (g.runs j r hr).2.2.1⟩) hins hdel
    have out : ∀ i, i < n → (i < op.pos ∨ op.pos + op.del ≤ i) → i ∉ ins ∧ i ∉ List.range' op.pos op.del := by
      intro i hi ho
      refine ⟨fun m => by have := hbig i m; omega, fun m => ?_⟩
      have : op.pos ≤ i ∧ i < op.pos + op.del := by simpa using m
      omega
    refine ⟨hg, ?_, ?_, ?_⟩
    · exact (back1_base n G ins _ w.next hg L 0 (by
        intro i hi
        have : i < L.length := by simpa using hi
        exact out i (by omega) (by omega))).1
    · exact back1_kill n G ins _ hbig (fun j r hr => (g.runs j r hr).2.1) hg Q L.length (by omega) hcount
    · exact (back1_base n G ins _ w.next hg R (L.length + Q.length) (by
        intro i hi
        have : L.length + Q.length ≤ i ∧ i < L.length + Q.length + R.length := by simpa using hi
        exact out i (by omega) (by omega))).2
  have split3 : ∀ Q' : List Base, Q'.length = Q.length →
      build n G 0 (L ++ Q' ++ R) = pref n G 0 L ++ pref n G L.length Q' ++ build n G (L.length + Q.length) R := by
    intro Q' h
    rw [List.append_assoc, build_append, build_append, Nat.zero_add, h, List.append_assoc]
  have hlenNew : (markB op.pos (op.pos + op.del) 0 bs).length = n := by rw [markB_length, g.len]
  have hzNew := markB_zero op.pos (op.pos + op.del) 0 bs g.zero
  have hspec : ∀ G' : Nat → List Run,
      runsOf G' = (if op.ins = [] then runsOf G else fun j => if j = op.pos then insKey (e.key, op.ins) (runsOf G j) else runsOf G j) →
      specOf G' (markB op.pos (op.pos + op.del) 0 bs) = specEdit (specOf G bs) e := by
    intro G' h
    simp [specEdit, ho, specOp, specOf, h, flags_markB]
  have hoff : ((op.pos : Int) + 0).toNat = op.pos := by omega
  by_cases hins : op.ins = []
  · -- 只有刪
    refine ⟨⟨build n G 0 (L ++ Q.map kill ++ R), w.next + op.ins.length,
        ⟨e.key, e.parents, [] ++ List.range' w.next op.ins.length, [] ++ List.range' op.pos op.del⟩ :: w.done, [e.key]⟩,
      G, markB op.pos (op.pos + op.del) 0 bs, ?_, ?_, hspec G (by simp [hins])⟩
    · have hall : e.parents.all (fun p => w.done.any (fun r => r.key == p)) = true := by simp [hp]
      unfold add
      rw [if_pos hall, ho]
      simp only [applyOps, hoff, hrm, hins, ↓reduceIte]
    · have hadd : add w e = some ⟨build n G 0 (L ++ Q.map kill ++ R), w.next + op.ins.length,
          ⟨e.key, e.parents, [] ++ List.range' w.next op.ins.length, [] ++ List.range' op.pos op.del⟩ :: w.done, [e.key]⟩ := by
        have hall : e.parents.all (fun p => w.done.any (fun r => r.key == p)) = true := by simp [hp]
        unfold add
        rw [if_pos hall, ho]
        simp only [applyOps, hoff, hrm, hins, ↓reduceIte]
      have inv' := (add_inv _ _ _ g.inv hadd).1
      obtain ⟨_, hl, hk, hr⟩ := back [] (by simp)
      refine ⟨inv', ?_, hlenNew, hzNew, by simp [hins]; exact g.big, ?_, ?_⟩
      · simp only [hp, hins, List.length_nil, List.range'_zero, List.append_nil, List.nil_append]
        rw [back_of_last _ _ _ _ _ _ hne, hbsnew]
        change (build n G 0 (L ++ Q.map kill ++ R)).map (back1 [] (List.range' op.pos op.del)) = _
        rw [split3 _ (by simp), split3 _ (by simp)]
        simp only [List.map_append, hl, hk, hr]
      · intro j r hr'
        obtain ⟨a, b, c, d, f⟩ := g.runs j r hr'
        refine ⟨a, b, by simp [hins]; exact c, List.mem_cons_of_mem _ d, fun cur => ?_⟩
        have := f cur
        simpa [keyOf, hins] using this
      · intro r hr'
        rcases List.mem_cons.mp hr' with rfl | hr'
        · simp
        · exact List.mem_cons_of_mem _ (g.old r hr')
  · -- 有插
    have hQR : ∀ x ∈ Q.map kill ++ R, x.2.2 ≠ -1 := by
      intro x hx
      rcases List.mem_append.mp hx with hx | hx
      · obtain ⟨c, _, rfl⟩ := List.mem_map.mp hx
        simp [kill]
      · simp [zR x hx]
    have assoc : L ++ Q.map kill ++ R = L ++ (Q.map kill ++ R) := List.append_assoc ..
    obtain ⟨tail, htail, hat⟩ := insert_build n G w.done e.key w.next op.ins L (Q.map kill ++ R) zL
      (by simp; omega) hQR (assoc ▸ hrmIds) (by
        intro r hr
        obtain ⟨a, _, c, d, f⟩ := g.runs _ r hr
        exact ⟨a, c, fun h => hnew (h ▸ d), f _⟩)
    rw [← assoc, hL] at hat
    rw [hL] at htail
    generalize hT : (G op.pos).takeWhile (fun r => !klt e.key r.key) = T at hat
    generalize hD : (G op.pos).dropWhile (fun r => !klt e.key r.key) = D at hat
    have hTD : G op.pos = T ++ D := by rw [← hT, ← hD, List.takeWhile_append_dropWhile]
    let r0 : Run := ⟨e.key, w.next, op.ins⟩
    let G' : Nat → List Run := fun j => if j = op.pos then insR r0 (G j) else G j
    have hG' : G' op.pos = T ++ r0 :: D := by simp [G', insR_eq, r0, hT, hD]
    have hadd : add w e = some ⟨pref n G 0 L ++ gapItems n op.pos T ++ run w.next (leftOf op.pos) (rightOf n op.pos) 0 op.ins
          ++ gapItems n op.pos D ++ tail, w.next + op.ins.length,
        ⟨e.key, e.parents, [] ++ List.range' w.next op.ins.length, [] ++ List.range' op.pos op.del⟩ :: w.done, [e.key]⟩ := by
      have hall : e.parents.all (fun p => w.done.any (fun r => r.key == p)) = true := by simp [hp]
      unfold add
      rw [if_pos hall, ho]
      simp only [applyOps, hoff, hrm, if_neg hins, hat]
    refine ⟨_, G', markB op.pos (op.pos + op.del) 0 bs, hadd, ?_, hspec G' ?_⟩
    · have inv' := (add_inv _ _ _ g.inv hadd).1
      have hnewIds : ∀ i ∈ List.range' w.next op.ins.length, w.next ≤ i := by
        intro i hi
        have : w.next ≤ i ∧ i < w.next + op.ins.length := by simpa using hi
        omega
      obtain ⟨hg, hl, hk, hr⟩ := back _ hnewIds
      have hrun := back1_new (List.range' op.pos op.del) n hdel op.ins w.next (leftOf op.pos) (rightOf n op.pos)
        (List.range' w.next op.ins.length) g.big (fun i hi => count_range'_one _ _ _ hi)
      refine ⟨inv', ?_, hlenNew, hzNew, by have := g.big; show n ≤ w.next + op.ins.length; omega, ?_, ?_⟩
      · simp only [hp, List.nil_append]
        rw [back_of_last _ _ _ _ _ _ hne, hbsnew]
        change ((pref n G 0 L ++ gapItems n op.pos T ++ run w.next (leftOf op.pos) (rightOf n op.pos) 0 op.ins
          ++ gapItems n op.pos D ++ tail).map (back1 (List.range' w.next op.ins.length) (List.range' op.pos op.del))) = _
        -- 新的式子：插入點之前與之後的縫不變
        have prefG : ∀ (l : List Base) (j : Nat), (j + l.length ≤ op.pos ∨ op.pos < j) → pref n G' j l = pref n G j l := by
          intro l
          induction l with
          | nil => intros; rfl
          | cons b l ih =>
            intro j h
            simp only [List.length_cons] at h
            have hj : j ≠ op.pos := by omega
            simp only [pref, G', if_neg hj]
            rw [← ih (j + 1) (by omega)]
        have hmid : (build n G' op.pos (Q.map (fun c => (c.1, true, 0)) ++ R)) =
            gapItems n op.pos (T ++ r0 :: D) ++ (tail.map (back1 (List.range' w.next op.ins.length) (List.range' op.pos op.del))) := by
          have buildG : ∀ (l : List Base) (j : Nat), op.pos < j → build n G' j l = build n G j l := by
            intro l
            induction l with
            | nil => intro j h; have : j ≠ op.pos := by omega
                     simp [build, G', this]
            | cons b l ih =>
              intro j h
              have : j ≠ op.pos := by omega
              simp only [build, G', if_neg this]
              rw [← ih (j + 1) (by omega)]
          have whole : (build n G op.pos (Q.map kill ++ R)).map (back1 (List.range' w.next op.ins.length) (List.range' op.pos op.del))
              = build n G op.pos (Q.map (fun c => (c.1, true, 0)) ++ R) := by
            have hk' := hk
            have hr' := hr
            rw [hL] at hk' hr'
            rw [build_append, build_append, List.map_append, hk']
            simp only [List.length_map]
            rw [hr']
          rw [htail, List.map_append, hg op.pos] at whole
          -- 兩邊開頭都是插入點那一縫
          have head : ∀ (l : List Base), ∃ t, build n G op.pos l = gapItems n op.pos (G op.pos) ++ t ∧
              build n G' op.pos l = gapItems n op.pos (G' op.pos) ++ t := by
            intro l
            cases l with
            | nil => exact ⟨[], by simp [build], by simp [build]⟩
            | cons b l =>
              refine ⟨baseItem op.pos b :: build n G (op.pos + 1) l, by simp [build], ?_⟩
              simp only [build]
              rw [buildG l (op.pos + 1) (by omega)]
          obtain ⟨t, h1, h2⟩ := head (Q.map (fun c => (c.1, true, 0)) ++ R)
          rw [h1] at whole
          rw [h2, hG', List.append_cancel_left whole]
        have hsplitNew : build n G' 0 (L ++ Q.map (fun c => (c.1, true, 0)) ++ R) =
            pref n G 0 L ++ build n G' op.pos (Q.map (fun c => (c.1, true, 0)) ++ R) := by
          rw [List.append_assoc, build_append, Nat.zero_add, hL, prefG L 0 (by omega)]
        have hT' : (gapItems n op.pos T).map (back1 (List.range' w.next op.ins.length) (List.range' op.pos op.del)) = gapItems n op.pos T
            ∧ (gapItems n op.pos D).map (back1 (List.range' w.next op.ins.length) (List.range' op.pos op.del)) = gapItems n op.pos D := by
          have := hg op.pos
          rw [hTD] at this
          simp only [gapItems, List.flatMap_append, List.map_append] at this
          exact List.append_inj this (by simp)
        rw [hsplitNew, hmid]
        simp only [List.map_append, hl, hT'.1, hT'.2, hrun]
        simp [gapItems, runItems, r0, List.append_assoc]
      · intro j r hr'
        have old : ∀ r ∈ G j, r.cs ≠ [] ∧ n ≤ r.first ∧ r.first + r.cs.length ≤ w.next + op.ins.length ∧ r.key ∈ e.key :: seen ∧
            ∀ cur, keyOf (⟨e.key, e.parents, [] ++ List.range' w.next op.ins.length, [] ++ List.range' op.pos op.del⟩ :: w.done) cur r.first = r.key := by
          intro r hr
          obtain ⟨a, b, c, d, f⟩ := g.runs j r hr
          refine ⟨a, b, by omega, List.mem_cons_of_mem _ d, fun cur => ?_⟩
          have hpos : 0 < r.cs.length := List.length_pos_iff.mpr a
          have : (List.range' w.next op.ins.length).contains r.first = false := by
            simp; omega
          simp only [keyOf, List.nil_append, List.find?_cons, this]
          exact f cur
        by_cases hj : j = op.pos
        · simp only [G', if_pos hj] at hr'
          rcases (mem_insR _ _ _).mp hr' with rfl | hr'
          · refine ⟨hins, g.big, Nat.le_refl _, by simp [r0], fun cur => ?_⟩
            have hpos : 0 < op.ins.length := List.length_pos_iff.mpr hins
            have : w.next ∈ List.range' w.next op.ins.length := by
              simp; omega
            simp only [keyOf, List.nil_append, List.find?_cons, List.contains_iff_mem.mpr this, r0]
          · exact old r hr'
        · simp only [G', if_neg hj] at hr'
          exact old r hr'
      · intro r hr'
        rcases List.mem_cons.mp hr' with rfl | hr'
        · simp
        · exact List.mem_cons_of_mem _ (g.old r hr')
    · rw [if_neg hins]
      funext j
      by_cases hj : j = op.pos
      · simp only [runsOf, G', if_pos hj, r0, runsOf_insR]
      · simp only [runsOf, G', if_neg hj]

/-! ### 整串 -/

theorem steps (n : Nat) : ∀ (es : List Edit) (w : Walker) (seen : List Key) (G : Nat → List Run) (bs : List Base), Good n w seen G bs →
    (∀ e ∈ es, e.parents = [] ∧ ∃ op, e.ops = [op] ∧ op.pos + op.del ≤ n) → (es.map (·.key)).Nodup → (∀ e ∈ es, e.key ∉ seen) →
    ∃ w' seen' G' bs', runAll w es = some w' ∧ Good n w' seen' G' bs' ∧ specOf G' bs' = es.foldl specEdit (specOf G bs)
  | [], w, seen, G, bs, g, _, _, _ => ⟨w, seen, G, bs, rfl, g, rfl⟩
  | e :: es, w, seen, G, bs, g, ok, nd, new => by
    obtain ⟨hp, op, ho, hfit⟩ := ok e (by simp)
    obtain ⟨w₁, G₁, bs₁, ha, g₁, s₁⟩ := step n w seen G bs e op g hp ho hfit (new e (by simp))
    simp only [List.map_cons, List.nodup_cons] at nd
    obtain ⟨w', seen', G', bs', hr, g', s'⟩ := steps n es w₁ _ G₁ bs₁ g₁ (fun x hx => ok x (List.mem_cons_of_mem _ hx)) nd.2 (by
      intro x hx h
      rcases List.mem_cons.mp h with h | h
      · exact nd.1 (List.mem_map.mpr ⟨x, hx, h⟩)
      · exact new x (List.mem_cons_of_mem _ hx) h)
    exact ⟨w', seen', G', bs', by simp [runAll, ha, hr], g', by rw [s', s₁, List.foldl_cons]⟩

def bases (base : List Nat) : List Base := base.map fun c => (c, false, 0)

theorem build_empty (n : Nat) : ∀ (base : List Nat) (j : Nat), build n (fun _ => []) j (bases base) = baseItems j base
  | [], _ => rfl
  | c :: cs, j => by
    have := build_empty n cs (j + 1)
    simp only [bases] at this
    simp [bases, build, gapItems, baseItem, baseItems, this]

theorem start_good (base : List Nat) : Good base.length (start base) [] (fun _ => []) (bases base) := by
  refine ⟨start_inv base, ?_, by simp [bases], ?_, Nat.le_refl _, by simp, by simp [start]⟩
  · rw [build_empty]
    show (baseItems 0 base).map _ = _
    refine map_id_on _ _ (fun x _ => ?_)
    simp [delta, closure, start]
  · intro b hb
    obtain ⟨c, _, rfl⟩ := List.mem_map.mp hb
    rfl

theorem visible_gap (n j : Nat) (rs : List Run) : visible (gapItems n j rs) = (rs.map fun r => (r.key, r.cs)).flatMap (·.2) := by
  induction rs with
  | nil => rfl
  | cons r rs ih =>
    have h : visible (runItems n j r) = r.cs := by
      have : (runItems n j r).filter (fun x => !x.deleted) = runItems n j r := by
        rw [List.filter_eq_self]
        intro x hx
        simp [run_alive _ _ _ _ _ x hx]
      have e := congrArg (List.map (·.2)) (run_sig r.cs r.first (leftOf j) (rightOf n j) (-1))
      rw [List.map_map, numbered_snd] at e
      unfold visible
      rw [this]
      exact e
    simp only [visible, gapItems, List.flatMap_cons, List.filter_append, List.map_append, List.map_cons] at *
    rw [h, ih]

theorem visible_build (n : Nat) (G : Nat → List Run) : ∀ (bs : List Base) (j : Nat), visible (build n G j bs) = specText (runsOf G) j (flags bs)
  | [], j => visible_gap n j (G j)
  | b :: bs, j => by
    have g := visible_gap n j (G j)
    have ih := visible_build n G bs (j + 1)
    simp only [visible, build, flags] at g ih ⊢
    cases h : b.2.1 <;>
      simp [List.filter_append, List.filter_cons, baseItem, h, specText, runsOf, g, ih]

theorem text_is_spec (base : List Nat) (es : List Edit) (ok : ∀ e ∈ es, SameBase base e) (nd : (es.map (·.key)).Nodup) :
    text base es = some (specText (es.foldl specEdit (specStart base)).gaps 0 (es.foldl specEdit (specStart base)).base) := by
  obtain ⟨w', seen', G', bs', hr, g', s'⟩ := steps base.length es _ [] _ _ (start_good base) ok nd (by simp)
  have e0 : specOf (fun _ => []) (bases base) = specStart base := by
    simp [specOf, specStart, flags, bases, Function.comp_def]
    rfl
  rw [e0] at s'
  have : visible w'.items = visible (build base.length G' 0 bs') := by
    rw [← g'.back]
    simp [switchTo, visible, List.filter_map, Function.comp_def]
  simp only [text, hr, Option.map_some, this, visible_build, ← s', specOf]

/-- **同一份底稿上各改一處，收到的先後不影響字。** 每一筆都放得下、身分不重複時，任兩個先後都算得出來，而且字相同。 -/
theorem same_base_same_text (base : List Nat) {l₁ l₂ : List Edit} (h : l₁.Perm l₂) (ok : ∀ e ∈ l₁, SameBase base e)
    (nd : (l₁.map (·.key)).Nodup) : text base l₁ = text base l₂ ∧ (text base l₁).isSome = true := by
  have ok2 : ∀ e ∈ l₂, SameBase base e := fun e he => ok e (h.mem_iff.mpr he)
  have nd2 := (h.map (·.key)).nodup_iff.mp nd
  rw [text_is_spec base l₁ ok nd, text_is_spec base l₂ ok2 nd2, specEdits_perm base h ok nd]
  exact ⟨rfl, rfl⟩

end Onden.Replay
