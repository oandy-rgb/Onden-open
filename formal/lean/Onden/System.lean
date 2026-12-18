/-
系統模型：任意台數的裝置，每一步是某一台做一個本機操作，或某一台收到另一台的整份狀態（送達）。
送達可以重複、可以不照先後（任何一台在任何時候把自己當時的狀態送給任何一台）。

這個檔證明 `Join.lean` 的前提 `WF` 對「由操作與送達產生的狀態」一定成立（`inv_reachable`），
並在其上得到定理 1c、2、3 與定理 6 的後半。

除了真的狀態 `st`，系統還記兩樣只為了證明而存在的東西（不是同步狀態，實作裡沒有）：
* `U`：每一台曾經做出的每一筆（宇宙）；
* `R n`：第 n 台收到過（含自己做的）的每一筆，未正規化。
-/
import Onden.Join
import Onden.Views

namespace Onden

/-! ## 一個狀態裡出現過的號碼 -/

def dotsOf (S : State) (d : Dot) : Prop :=
  (∃ e ∈ S.lives, e.dot = d ∨ ∃ p ∈ e.seen, p.1 = d) ∨ (∃ c ∈ S.cells, c.dot = d ∨ d ∈ c.saw) ∨
  (∃ x ∈ S.dismissals, x.dot = d ∨ ∃ p ∈ x.items, p.1 = d)

theorem dotsOf_mono {S T : State} (h : Sub S T) {d} : dotsOf S d → dotsOf T d := by
  rintro (⟨e, he, hd⟩ | ⟨c, hc, hd⟩ | ⟨x, hx, hd⟩)
  · exact Or.inl ⟨e, h.1 e he, hd⟩
  · exact Or.inr (Or.inl ⟨c, h.2.1 c hc, hd⟩)
  · exact Or.inr (Or.inr ⟨x, h.2.2 x hx, hd⟩)

theorem dotsOf_union {S T : State} {d} : dotsOf (union S T) d → dotsOf S d ∨ dotsOf T d := by
  rintro (⟨e, he, hd⟩ | ⟨c, hc, hd⟩ | ⟨x, hx, hd⟩)
  · rcases List.mem_append.mp he with he | he
    · exact Or.inl (Or.inl ⟨e, he, hd⟩)
    · exact Or.inr (Or.inl ⟨e, he, hd⟩)
  · rcases List.mem_append.mp hc with hc | hc
    · exact Or.inl (Or.inr (Or.inl ⟨c, hc, hd⟩))
    · exact Or.inr (Or.inr (Or.inl ⟨c, hc, hd⟩))
  · rcases List.mem_append.mp hx with hx | hx
    · exact Or.inl (Or.inr (Or.inr ⟨x, hx, hd⟩))
    · exact Or.inr (Or.inr (Or.inr ⟨x, hx, hd⟩))

theorem dots_cell {S : State} {c : Cell} (h : c ∈ S.cells) : dotsOf S c.dot :=
  Or.inr (Or.inl ⟨c, h, Or.inl rfl⟩)
theorem dots_saw {S : State} {c : Cell} (h : c ∈ S.cells) {d} (hd : d ∈ c.saw) : dotsOf S d :=
  Or.inr (Or.inl ⟨c, h, Or.inr hd⟩)
theorem dots_seen {S : State} {e : LifeEvent} (h : e ∈ S.lives) {p} (hp : p ∈ e.seen) : dotsOf S p.1 :=
  Or.inl ⟨e, h, Or.inr ⟨p, hp, rfl⟩⟩
theorem dots_item {S : State} {x : DismissEvent} (h : x ∈ S.dismissals) {p} (hp : p ∈ x.items) :
    dotsOf S p.1 := Or.inr (Or.inr ⟨x, h, Or.inr ⟨p, hp, rfl⟩⟩)

/-! ## 系統 -/

def upd {α} (f : Node → α) (n : Node) (v : α) : Node → α := fun m => if m = n then v else f m

@[simp] theorem upd_same {α} (f : Node → α) (n : Node) (v : α) : upd f n v n = v := by simp [upd]
theorem upd_other {α} (f : Node → α) {n m : Node} (v : α) (h : m ≠ n) : upd f n v m = f m := by
  simp [upd, h]

structure Sys where
  /-- 每一台曾經做出的每一筆（只為了證明）。 -/
  U : State
  /-- 每一台收到過的每一筆，未正規化（只為了證明）。 -/
  R : Node → State
  /-- 每一台真的存著的狀態。 -/
  st : Node → State
  /-- 每一台下一個序號。 -/
  next : Node → Nat

def Sys.init : Sys := ⟨State.empty, fun _ => State.empty, fun _ => State.empty, fun _ => 1⟩

/-- 第 n 台做一個本機操作，加入 `N`。 -/
def Sys.localOp (σ : Sys) (n : Node) (N : State) : Sys where
  U := union σ.U N
  R := upd σ.R n (union (σ.R n) N)
  st := upd σ.st n (apply (σ.st n) N)
  next := upd σ.next n (σ.next n + 1)

/-- 第 m 台收到第 n 台當時的整份狀態。 -/
def Sys.deliver (σ : Sys) (m n : Node) : Sys :=
  { σ with R := upd σ.R m (union (σ.R m) (σ.R n)), st := upd σ.st m (merge (σ.st m) (σ.st n)) }

/-- 這一台下一個新的號碼。 -/
def Sys.newDot (σ : Sys) (n : Node) : Dot := ⟨n, σ.next n⟩

inductive Step : Sys → Sys → Prop
  | create (σ : Sys) (n : Node) (fields : List (UnitName × Val)) :
      ¬ alive (life (σ.st n)) → (fields.map Prod.fst).Nodup →
      Step σ (σ.localOp n (createN (σ.st n) (σ.newDot n) fields))
  /-- 寫一格（`p.deleted` 是清空：一筆普通寫入）；`two` 時這一格掛在第二則筆記上。 -/
  | write (σ : Sys) (n : Node) (u : UnitName) (p : Payload) (two : Bool) :
      alive (life (σ.st n)) → (two = true → alive (life2 (σ.st n))) →
      Step σ (σ.localOp n (writeN (σ.st n) (σ.newDot n) u p two))
  | purge (σ : Sys) (n : Node) :
      alive (life (σ.st n)) → Step σ (σ.localOp n (purgeN (σ.st n) (σ.newDot n)))
  /-- 第二則筆記建立或重建（以同一個 id）。 -/
  | create2 (σ : Sys) (n : Node) :
      ¬ alive (life2 (σ.st n)) → Step σ (σ.localOp n (create2N (σ.st n) (σ.newDot n)))
  /-- 第二則筆記永久刪除。 -/
  | purge2 (σ : Sys) (n : Node) :
      alive (life2 (σ.st n)) → Step σ (σ.localOp n (purge2N (σ.st n) (σ.newDot n)))
  | dismiss (σ : Sys) (n : Node) (D : List Cell) :
      (∀ c ∈ D, c ∈ rescue (σ.st n)) → Step σ (σ.localOp n (dismissN (σ.newDot n) D))
  | deliver (σ : Sys) (m n : Node) : Step σ (σ.deliver m n)

inductive Reachable : Sys → Prop
  | init : Reachable Sys.init
  | step {σ σ' : Sys} : Reachable σ → Step σ σ' → Reachable σ'

/-! ## 不變條件 -/

/-- 不靠「照因果順序送達」就成立的不變條件：只送一部分、亂序、重送都保持（`Partial.lean`）。
定理 1–6 只用這些（`closed`、`together` 這兩條只在整份送達下成立，給性質 7 用）。 -/
structure Core (σ : Sys) : Prop where
  wf : WF σ.U
  sub : ∀ n, Sub (σ.R n) σ.U
  /-- 一台的狀態只取決於它收到過哪些（定理 3 的核心）。 -/
  st : ∀ n, σ.st n ≈ₛ norm (σ.R n)
  /-- 新的號碼沒出現過。 -/
  fresh : ∀ d, dotsOf σ.U d → d.seq < σ.next d.origin
  /-- 一個號碼在一個欄位只有一筆寫入（同一個號碼在每一台內容相同）：兩份只可能差在值與「有沒有值」（`bare` 相同）。 -/
  unique : ∀ x ∈ σ.U.cells, ∀ y ∈ σ.U.cells, x.dot = y.dot → x.unit = y.unit → x.bare = y.bare
  /-- 一格看過的號碼，在同一欄位、同一代有一格（寫的那一台當時握有它；不要求收件的一方也收到了）。 -/
  sawHeld : ∀ c ∈ σ.U.cells, ∀ d ∈ c.saw,
    ∃ z ∈ σ.U.cells, z.dot = d ∧ z.unit = c.unit ∧ z.gen = c.gen ∧ z.genOther = c.genOther
  /-- 一次重建，建立它的那一台握有它建立時的代數所對應的紀錄（定理 6 的後半）。 -/
  recreateAt : ∀ e ∈ σ.U.lives, e.life % 2 = 1 → e.life ≠ 1 →
    ∃ e' ∈ (σ.R e.dot.origin).lives, e'.life + 1 = e.life
  /-- 號碼從 1 起（0 留給壓實時「留下的代數」那個沒有號碼意義的紀錄，`Compaction.lean`）。 -/
  pos : ∀ d, dotsOf σ.U d → 1 ≤ d.seq
  nextPos : ∀ o, 1 ≤ σ.next o

/-- 整份送達（照因果順序）下另外成立的三條。部分送達下不成立：一台可能先收到一格、後收到它看過的；
同一個號碼的幾格可能分開到；可能先收到重建、後收到它建在其上的刪除。 -/
structure Inv (σ : Sys) : Prop extends Core σ where
  /-- 收到一筆，就收到了它看過的那幾筆（寫的那台當時握有它們，整份送達會一起帶過來）。 -/
  closed : ∀ n, ∀ c ∈ (σ.R n).cells, ∀ d ∈ c.saw,
    ∃ z ∈ (σ.R n).cells, z.dot = d ∧ z.unit = c.unit ∧ z.gen = c.gen ∧ z.genOther = c.genOther
  /-- 同一個號碼寫的幾格一起送達。 -/
  together : ∀ n, ∀ c ∈ (σ.R n).cells, ∀ z ∈ σ.U.cells, z.dot = c.dot → z ∈ (σ.R n).cells
  /-- 握有一次重建，就握有建立它時那一台的代數所對應的紀錄。 -/
  recreate : ∀ n, ∀ e ∈ (σ.R n).lives, e.life % 2 = 1 → e.life ≠ 1 →
    ∃ e' ∈ (σ.R n).lives, e'.life + 1 = e.life

theorem Core.newDot_fresh {σ : Sys} (hI : Core σ) (n : Node) : ¬ dotsOf σ.U (σ.newDot n) := by
  intro h; have := hI.fresh _ h; simp [Sys.newDot] at this

theorem Core.st_cells {σ : Sys} (hI : Core σ) {n c} (h : c ∈ (σ.st n).cells) :
    c ∈ (norm (σ.R n)).cells := ((hI.st n).2.1 c).mp h
theorem Core.st_R {σ : Sys} (hI : Core σ) {n c} (h : c ∈ (σ.st n).cells) : c ∈ (σ.R n).cells :=
  (mem_norm_cells.mp (hI.st_cells h)).1
theorem Core.st_U {σ : Sys} (hI : Core σ) {n c} (h : c ∈ (σ.st n).cells) : c ∈ σ.U.cells :=
  (hI.sub n).2.1 c (hI.st_R h)
theorem Core.st_sub {σ : Sys} (hI : Core σ) (n : Node) : Sub (σ.st n) σ.U :=
  ((hI.st n).sub.trans (norm_sub _)).trans (hI.sub n)
theorem Core.life_st {σ : Sys} (hI : Core σ) (n : Node) : life (σ.st n) = life (σ.R n) :=
  (life_congr (hI.st n)).trans (life_norm _)

/-! ## 本機操作保持不變條件 -/

/-- 一次本機操作加入的東西，號碼都是 `d`。 -/
def AllDot (N : State) (d : Dot) : Prop :=
  (∀ e ∈ N.lives, e.dot = d) ∧ (∀ c ∈ N.cells, c.dot = d) ∧ (∀ x ∈ N.dismissals, x.dot = d)

/-- 一個本機操作加入的 `N` 要滿足的條件（每個操作各自證明；不靠整份送達）。 -/
structure LocalCore (σ : Sys) (n : Node) (N : State) : Prop where
  wf : WF (union σ.U N)
  dots : ∀ d, dotsOf N d → d = σ.newDot n ∨ dotsOf σ.U d
  allDot : AllDot N (σ.newDot n)
  sawHeld : ∀ c ∈ N.cells, ∀ d ∈ c.saw,
    ∃ z ∈ σ.U.cells, z.dot = d ∧ z.unit = c.unit ∧ z.gen = c.gen ∧ z.genOther = c.genOther
  unique : ∀ x ∈ N.cells, ∀ y ∈ N.cells, x.unit = y.unit → x = y
  recreate : ∀ e ∈ N.lives, e.life % 2 = 1 → e.life ≠ 1 → ∃ e' ∈ (σ.R n).lives, e'.life + 1 = e.life

/-- 整份送達下另外要的：新的一格看過的，這一台收到過。 -/
structure LocalOK (σ : Sys) (n : Node) (N : State) : Prop extends LocalCore σ n N where
  closed : ∀ c ∈ N.cells, ∀ d ∈ c.saw,
    ∃ z ∈ (σ.R n).cells, z.dot = d ∧ z.unit = c.unit ∧ z.gen = c.gen ∧ z.genOther = c.genOther

theorem localOp_R_grows (σ : Sys) (n : Node) (N : State) (m : Node) :
    Sub (σ.R m) ((σ.localOp n N).R m) := by
  by_cases hm : m = n
  · subst hm; simp only [Sys.localOp, upd_same]; exact sub_union_left _ _
  · simp only [Sys.localOp, upd_other _ _ hm]; exact Sub.refl _

theorem localOp_core {σ : Sys} {n : Node} {N : State} (hI : Core σ) (h : LocalCore σ n N) :
    Core (σ.localOp n N) := by
  have hfresh := hI.newDot_fresh n
  have hUU : Sub σ.U (union σ.U N) := sub_union_left _ _
  have hRn : Sub (union (σ.R n) N) (union σ.U N) :=
    union_sub ((hI.sub n).trans hUU) (sub_union_right _ _)
  -- 新的一格的號碼沒在舊的宇宙出現過
  have newCell : ∀ c ∈ N.cells, ¬ dotsOf σ.U c.dot := fun c hc => by
    rw [h.allDot.2.1 c hc]; exact hfresh
  constructor
  · exact h.wf
  · intro m
    by_cases hm : m = n
    · subst hm; simp only [Sys.localOp, upd_same]; exact hRn
    · simp only [Sys.localOp, upd_other _ _ hm]; exact (hI.sub m).trans hUU
  · intro m
    by_cases hm : m = n
    · subst hm
      simp only [Sys.localOp, upd_same, apply]
      exact (norm_congr (union_congr (hI.st m) (Same.refl N))).trans
        (absorb_left h.wf ((hI.sub m).trans hUU))
    · simp only [Sys.localOp, upd_other _ _ hm]; exact hI.st m
  · intro d hd
    simp only [Sys.localOp]
    rcases dotsOf_union hd with hd | hd
    · have := hI.fresh d hd
      by_cases ho : d.origin = n
      · rw [ho] at this ⊢; simp; omega
      · rw [upd_other _ _ ho]; exact this
    · rcases h.dots d hd with rfl | hd
      · simp [Sys.newDot]
      · have := hI.fresh d hd
        by_cases ho : d.origin = n
        · rw [ho] at this ⊢; simp; omega
        · rw [upd_other _ _ ho]; exact this
  · intro x hx y hy hd hu
    simp only [Sys.localOp, union_cells, List.mem_append] at hx hy
    rcases hx with hx | hx <;> rcases hy with hy | hy
    · exact hI.unique x hx y hy hd hu
    · exact absurd (hd ▸ dots_cell hx) (newCell y hy)
    · exact absurd (hd.symm ▸ dots_cell hy) (newCell x hx)
    · exact congrArg Cell.bare (h.unique x hx y hy hu)
  · intro c hc d hd
    simp only [Sys.localOp, union_cells, List.mem_append] at hc ⊢
    rcases hc with hc | hc
    · obtain ⟨z, hz, h1⟩ := hI.sawHeld c hc d hd; exact ⟨z, Or.inl hz, h1⟩
    · obtain ⟨z, hz, h1⟩ := h.sawHeld c hc d hd; exact ⟨z, Or.inl hz, h1⟩
  · intro e he hodd hne
    simp only [Sys.localOp, union_lives, List.mem_append] at he
    rcases he with he | he
    · obtain ⟨e', he', h1⟩ := hI.recreateAt e he hodd hne
      exact ⟨e', (localOp_R_grows σ n N _).1 e' he', h1⟩
    · obtain ⟨e', he', h1⟩ := h.recreate e he hodd hne
      have ho : e.dot.origin = n := by rw [h.allDot.1 e he]; rfl
      rw [ho]
      exact ⟨e', (localOp_R_grows σ n N n).1 e' he', h1⟩
  · intro d hd
    rcases dotsOf_union hd with hd | hd
    · exact hI.pos d hd
    · rcases h.dots d hd with rfl | hd
      · exact hI.nextPos n
      · exact hI.pos d hd
  · intro o
    simp only [Sys.localOp]
    by_cases ho : o = n
    · rw [ho]; simp
    · rw [upd_other _ _ ho]; exact hI.nextPos o

theorem localOp_inv {σ : Sys} {n : Node} {N : State} (hI : Inv σ) (h : LocalOK σ n N) :
    Inv (σ.localOp n N) := by
  have hfresh := hI.newDot_fresh n
  have newCell : ∀ c ∈ N.cells, ¬ dotsOf σ.U c.dot := fun c hc => by
    rw [h.allDot.2.1 c hc]; exact hfresh
  refine { toCore := localOp_core hI.toCore h.toLocalCore, closed := ?_, together := ?_,
           recreate := ?_ }
  · intro m c hc d hd
    by_cases hm : m = n
    · subst hm
      simp only [Sys.localOp, upd_same, union_cells, List.mem_append] at hc ⊢
      rcases hc with hc | hc
      · obtain ⟨z, hz, h1⟩ := hI.closed m c hc d hd; exact ⟨z, Or.inl hz, h1⟩
      · obtain ⟨z, hz, h1⟩ := h.closed c hc d hd; exact ⟨z, Or.inl hz, h1⟩
    · simp only [Sys.localOp, upd_other _ _ hm] at hc ⊢; exact hI.closed m c hc d hd
  · intro m c hc z hz hzc
    simp only [Sys.localOp, union_cells, List.mem_append] at hz
    by_cases hm : m = n
    · subst hm
      simp only [Sys.localOp, upd_same, union_cells, List.mem_append] at hc ⊢
      rcases hc with hc | hc <;> rcases hz with hz | hz
      · exact Or.inl (hI.together m c hc z hz hzc)
      · exact absurd (hzc ▸ dots_cell ((hI.sub m).2.1 c hc)) (newCell z hz)
      · exact absurd (hzc ▸ dots_cell hz) (newCell c hc)
      · exact Or.inr hz
    · simp only [Sys.localOp, upd_other _ _ hm] at hc ⊢
      rcases hz with hz | hz
      · exact hI.together m c hc z hz hzc
      · exact absurd (hzc ▸ dots_cell ((hI.sub m).2.1 c hc)) (newCell z hz)
  · intro m e he hodd hne
    by_cases hm : m = n
    · subst hm
      simp only [Sys.localOp, upd_same, union_lives, List.mem_append] at he ⊢
      rcases he with he | he
      · obtain ⟨e', he', h1⟩ := hI.recreate m e he hodd hne; exact ⟨e', Or.inl he', h1⟩
      · obtain ⟨e', he', h1⟩ := h.recreate e he hodd hne; exact ⟨e', Or.inl he', h1⟩
    · simp only [Sys.localOp, upd_other _ _ hm] at he ⊢; exact hI.recreate m e he hodd hne

/-! ### 各操作 -/

theorem mem_sawFor {S : State} {u g o d} :
    d ∈ sawFor S u g o ↔
      ∃ h ∈ S.cells, (h.unit = u ∧ h.gen = g ∧ h.genOther = o) ∧ (d = h.dot ∨ d ∈ h.saw) := by
  simp [sawFor, List.mem_flatMap, List.mem_filter, and_assoc]

theorem mem_dismissItems {D : List Cell} {p : Dot × UnitName} :
    p ∈ dismissItems D ↔ ∃ c ∈ D, p = (c.dot, c.unit) ∨ ∃ d ∈ c.saw, p = (d, c.unit) := by
  simp only [dismissItems, List.mem_flatMap, List.mem_cons, List.mem_map]
  constructor
  · rintro ⟨c, hc, h | ⟨d, hd, rfl⟩⟩
    · exact ⟨c, hc, Or.inl h⟩
    · exact ⟨c, hc, Or.inr ⟨d, hd, rfl⟩⟩
  · rintro ⟨c, hc, h | ⟨d, hd, rfl⟩⟩
    · exact ⟨c, hc, Or.inl h⟩
    · exact ⟨c, hc, Or.inr ⟨d, hd, rfl⟩⟩

theorem mem_filter_items {S : State} {P : Cell → Prop} [DecidablePred P] {p : Dot × UnitName} :
    p ∈ dismissItems (S.cells.filter (fun c => decide (P c))) ↔
      ∃ c ∈ S.cells, P c ∧ (p = (c.dot, c.unit) ∨ ∃ d ∈ c.saw, p = (d, c.unit)) := by
  rw [mem_dismissItems]
  constructor
  · rintro ⟨c, hc, h⟩
    have hc' := List.mem_filter.mp hc
    exact ⟨c, hc'.1, by simpa using hc'.2, h⟩
  · rintro ⟨c, hc, hg, h⟩
    exact ⟨c, List.mem_filter.mpr ⟨hc, by simpa using hg⟩, h⟩

theorem mem_purgeSeen {S : State} {g} {p : Dot × UnitName} :
    p ∈ purgeSeen S g ↔
      ∃ c ∈ S.cells, c.gen = g ∧ (p = (c.dot, c.unit) ∨ ∃ d ∈ c.saw, p = (d, c.unit)) :=
  mem_filter_items

theorem mem_purgeSeen2 {S : State} {g} {p : Dot × UnitName} :
    p ∈ purgeSeen2 S g ↔
      ∃ c ∈ S.cells, c.genOther = g ∧ (p = (c.dot, c.unit) ∨ ∃ d ∈ c.saw, p = (d, c.unit)) :=
  mem_filter_items

/-- 一組握有的格 `D` 收成的「號碼＋欄位」（按掉的 `items`、刪除的 `seen`）對「看過」封閉：
收進一格，就收進它看過的同一欄位的格。按掉、兩則筆記的永久刪除都用這一條。 -/
theorem Core.itemsClosed {σ : Sys} (hI : Core σ) {D : List Cell} (hD : ∀ c ∈ D, c ∈ σ.U.cells)
    {x : Cell} (hx : x ∈ σ.U.cells) (hi : (x.dot, x.unit) ∈ dismissItems D) :
    ∀ d ∈ x.saw, (d, x.unit) ∈ dismissItems D := by
  obtain ⟨c, hc, hci⟩ := mem_dismissItems.mp hi
  have hcU := hD c hc
  intro d hdx
  apply mem_dismissItems.mpr
  rcases hci with hci | ⟨d', hd', hci⟩
  · -- 收的就是 x 這一格（或它的另一份副本）
    simp only [Prod.mk.injEq] at hci
    obtain ⟨-, -, -, -, hsaw, -⟩ := bare_keys (hI.unique x hx c hcU hci.1 hci.2)
    refine ⟨c, hc, Or.inr ⟨d, hsaw ▸ hdx, ?_⟩⟩
    rw [hci.2]
  · -- x 是收的那一格看過的
    simp only [Prod.mk.injEq] at hci
    obtain ⟨z, hz, hzd, hzu, hzg, hzo⟩ := hI.sawHeld c hcU d' hd'
    obtain ⟨-, -, hg, ho, -⟩ :=
      bare_keys (hI.unique x hx z hz (hci.1.trans hzd.symm) (hci.2.trans hzu.symm))
    have hxc : x.dot ∈ c.saw := by rw [hci.1]; exact hd'
    refine ⟨c, hc, Or.inr ⟨d, hI.wf.sawTrans x hx c hcU hci.2 (hg.trans hzg) (ho.trans hzo) hxc d hdx, ?_⟩⟩
    rw [hci.2]

/-- 舊宇宙的 `WF` 加上「新東西沒有一格、一個刪除、一次按掉」時：只要逐項檢查新加的部分。 -/
theorem wf_union_of {U N : State} (hU : WF U)
    (sawTransN : ∀ x ∈ U.cells ++ N.cells, ∀ y ∈ U.cells ++ N.cells, x.unit = y.unit → x.gen = y.gen →
      x.genOther = y.genOther → x.dot ∈ y.saw → (x ∈ N.cells ∨ y ∈ N.cells) → ∀ d ∈ x.saw, d ∈ y.saw)
    (acyclicN : ∀ x ∈ N.cells, x.dot ∉ x.saw)
    (seenN : ∀ e ∈ U.lives ++ N.lives, ∀ x ∈ U.cells ++ N.cells,
      (x.dot, x.unit) ∈ e.seen → (e ∈ N.lives ∨ x ∈ N.cells) → ∀ d ∈ x.saw, (d, x.unit) ∈ e.seen)
    (dismissN : ∀ e ∈ U.dismissals ++ N.dismissals, ∀ x ∈ U.cells ++ N.cells,
      (x.dot, x.unit) ∈ e.items → (e ∈ N.dismissals ∨ x ∈ N.cells) → ∀ d ∈ x.saw, (d, x.unit) ∈ e.items) :
    WF (union U N) := by
  constructor
  · intro x hx y hy hu hg ho hd
    simp only [union_cells] at hx hy
    by_cases hn : x ∈ N.cells ∨ y ∈ N.cells
    · exact sawTransN x hx y hy hu hg ho hd hn
    · have hx' := (List.mem_append.mp hx).resolve_right (fun h => hn (Or.inl h))
      have hy' := (List.mem_append.mp hy).resolve_right (fun h => hn (Or.inr h))
      exact hU.sawTrans x hx' y hy' hu hg ho hd
  · intro x hx
    simp only [union_cells] at hx
    rcases List.mem_append.mp hx with hx | hx
    · exact hU.acyclic x hx
    · exact acyclicN x hx
  · intro e he x hx hs
    simp only [union_lives, union_cells] at he hx
    by_cases hn : e ∈ N.lives ∨ x ∈ N.cells
    · exact seenN e he x hx hs hn
    · have he' := (List.mem_append.mp he).resolve_right (fun h => hn (Or.inl h))
      have hx' := (List.mem_append.mp hx).resolve_right (fun h => hn (Or.inr h))
      exact hU.seenClosed e he' x hx' hs
  · intro e he x hx hi
    simp only [union_dismissals, union_cells] at he hx
    by_cases hn : e ∈ N.dismissals ∨ x ∈ N.cells
    · exact dismissN e he x hx hi hn
    · have he' := (List.mem_append.mp he).resolve_right (fun h => hn (Or.inl h))
      have hx' := (List.mem_append.mp hx).resolve_right (fun h => hn (Or.inr h))
      exact hU.dismissClosed e he' x hx' hi

theorem nodup_fst {α β} {l : List (α × β)} (h : (l.map Prod.fst).Nodup) {f f'}
    (hf : f ∈ l) (hf' : f' ∈ l) (he : f.1 = f'.1) : f = f' := by
  induction l with
  | nil => simp at hf
  | cons a l ih =>
    simp only [List.map_cons, List.nodup_cons, List.mem_map] at h
    have h1 := List.mem_cons.mp hf
    have h2 := List.mem_cons.mp hf'
    rcases h1 with h1 | h1 <;> rcases h2 with h2 | h2
    · rw [h1, h2]
    · exact absurd ⟨f', h2, by rw [← he, h1]⟩ h.1
    · exact absurd ⟨f, h1, by rw [he, h2]⟩ h.1
    · exact ih h.2 h1 h2

theorem createN_allDot (S : State) (d : Dot) (fields : List (UnitName × Val)) :
    AllDot (createN S d fields) d := by
  refine ⟨fun e h => ?_, fun c h => ?_, fun x h => ?_⟩
  · simp only [createN, List.mem_singleton] at h; subst h; rfl
  · simp only [createN, List.mem_map] at h; obtain ⟨f, _, rfl⟩ := h; rfl
  · simp [createN] at h

/-- 一筆寫入的幾格（`writeN` 是一格、`writesN` 是好幾格）。 -/
def cellsN (S : State) (d : Dot) (two : Bool) (k : Nat) (fs : List (UnitName × Payload)) : State :=
  ⟨[], fs.map (cellOf S d two k), []⟩

theorem writeN_eq (S : State) (d : Dot) (u : UnitName) (p : Payload) (two : Bool) :
    writeN S d u p two = cellsN S d two 1 [(u, p)] := rfl
theorem writesN_eq (S : State) (d : Dot) (fs : List (UnitName × Payload)) :
    writesN S d fs = cellsN S d false fs.length fs := rfl

theorem cellsN_allDot (S : State) (d : Dot) (two : Bool) (k : Nat) (fs : List (UnitName × Payload)) :
    AllDot (cellsN S d two k fs) d := by
  refine ⟨fun e h => ?_, fun c h => ?_, fun x h => ?_⟩
  · simp [cellsN] at h
  · simp only [cellsN, List.mem_map] at h; obtain ⟨f, _, rfl⟩ := h; rfl
  · simp [cellsN] at h

theorem writeN_allDot (S : State) (d : Dot) (u : UnitName) (p : Payload) (two : Bool) :
    AllDot (writeN S d u p two) d := by rw [writeN_eq]; exact cellsN_allDot _ _ _ _ _

theorem writesN_allDot (S : State) (d : Dot) (fs : List (UnitName × Payload)) :
    AllDot (writesN S d fs) d := by rw [writesN_eq]; exact cellsN_allDot _ _ _ _ _

theorem purgeN_allDot (S : State) (d : Dot) : AllDot (purgeN S d) d := by
  refine ⟨fun e h => ?_, fun c h => ?_, fun x h => ?_⟩
  · simp only [purgeN, List.mem_singleton] at h; subst h; rfl
  · simp [purgeN] at h
  · simp [purgeN] at h

theorem create2N_allDot (S : State) (d : Dot) : AllDot (create2N S d) d := by
  refine ⟨fun e h => ?_, fun c h => ?_, fun x h => ?_⟩
  · simp only [create2N, List.mem_singleton] at h; subst h; rfl
  · simp [create2N] at h
  · simp [create2N] at h

theorem purge2N_allDot (S : State) (d : Dot) : AllDot (purge2N S d) d := by
  refine ⟨fun e h => ?_, fun c h => ?_, fun x h => ?_⟩
  · simp only [purge2N, List.mem_singleton] at h; subst h; rfl
  · simp [purge2N] at h
  · simp [purge2N] at h

theorem dismissN_allDot (d : Dot) (D : List Cell) : AllDot (dismissN d D) d := by
  refine ⟨fun e h => ?_, fun c h => ?_, fun x h => ?_⟩
  · simp [dismissN] at h
  · simp [dismissN] at h
  · simp only [dismissN, List.mem_singleton] at h; subst h; rfl

theorem create_core {σ : Sys} (hI : Core σ) (n : Node) (fields : List (UnitName × Val))
    (hnd : (fields.map Prod.fst).Nodup) :
    LocalCore σ n (createN (σ.st n) (σ.newDot n) fields) := by
  have hcell : ∀ c ∈ (createN (σ.st n) (σ.newDot n) fields).cells,
      c.dot = σ.newDot n ∧ c.saw = [] := by
    intro c hc; simp only [createN, List.mem_map] at hc
    obtain ⟨f, _, rfl⟩ := hc; exact ⟨rfl, rfl⟩
  have hlife : ∀ e ∈ (createN (σ.st n) (σ.newDot n) fields).lives,
      e.seen = [] ∧ e.life = life (σ.st n) + 1 := by
    intro e he; simp [createN] at he; subst he; exact ⟨rfl, rfl⟩
  refine ⟨?_, ?_, createN_allDot _ _ _, ?_, ?_, ?_⟩
  · apply wf_union_of hI.wf
    · intro x _ y hy _ _ _ hd hn
      rcases hn with hn | hn
      · rw [(hcell x hn).2]; simp
      · rcases List.mem_append.mp hy with hy | hy
        · exact absurd hn (by intro h; have := (hcell y h).1; exact (hI.newDot_fresh n) (this ▸ dots_cell hy))
        · rw [(hcell y hy).2] at hd; simp at hd
    · intro x hx; rw [(hcell x hx).2]; simp
    · intro e he x hx hs hn
      rcases hn with hn | hn
      · rw [(hlife e hn).1] at hs; simp at hs
      · rw [(hcell x hn).2]; simp
    · intro e he x hx _ hn
      rcases hn with hn | hn
      · simp [createN] at hn
      · rw [(hcell x hn).2]; simp
  · intro d hd
    rcases hd with ⟨e, he, hd⟩ | ⟨c, hc, hd⟩ | ⟨x, hx, _⟩
    · rw [(hlife e he).1] at hd; simp [createN] at he; subst he; simp at hd; exact Or.inl hd.symm
    · rw [(hcell c hc).2, (hcell c hc).1] at hd; simp at hd; exact Or.inl hd.symm
    · simp [createN] at hx
  · intro c hc d hd; rw [(hcell c hc).2] at hd; simp at hd
  · intro x hx y hy hu
    simp only [createN, List.mem_map] at hx hy
    obtain ⟨f, hf, rfl⟩ := hx
    obtain ⟨f', hf', rfl⟩ := hy
    rw [nodup_fst hnd hf hf' hu]
  · intro e he hodd hne
    rw [(hlife e he).2] at hodd hne
    have hl0 : life (σ.R n) ≠ 0 := by rw [← hI.life_st]; omega
    rcases maxLife_mem (σ.R n).lives with h0 | ⟨e', he', hl⟩
    · exact absurd h0 hl0
    · exact ⟨e', he', by rw [(hlife e he).2, hI.life_st, hl]; rfl⟩

theorem create_ok {σ : Sys} (hI : Inv σ) (n : Node) (fields : List (UnitName × Val))
    (hnd : (fields.map Prod.fst).Nodup) :
    LocalOK σ n (createN (σ.st n) (σ.newDot n) fields) := by
  refine { toLocalCore := create_core hI.toCore n fields hnd, closed := ?_ }
  intro c hc d hd
  simp only [createN, List.mem_map] at hc
  obtain ⟨f, _, rfl⟩ := hc; simp at hd

/-- 一筆寫入的幾格（欄位不重複）：寫入、清空、改名、掛在第二則筆記上的格都是這一種。 -/
theorem cellsN_core {σ : Sys} (hI : Core σ) (n : Node) (two : Bool) (k : Nat)
    (fs : List (UnitName × Payload)) (hnd : (fs.map Prod.fst).Nodup) :
    LocalCore σ n (cellsN (σ.st n) (σ.newDot n) two k fs) := by
  let S := σ.st n
  let g := genOf (life S)
  let o := if two then genOf (life2 S) else 0
  have hy : ∀ c ∈ (cellsN S (σ.newDot n) two k fs).cells,
      c.dot = σ.newDot n ∧ c.gen = g ∧ c.genOther = o ∧ c.saw = sawFor S c.unit g o := by
    intro c hc; simp only [cellsN, List.mem_map] at hc; obtain ⟨f, _, rfl⟩ := hc
    exact ⟨rfl, rfl, rfl, rfl⟩
  have hfresh := hI.newDot_fresh n
  have sawOld : ∀ u, ∀ d ∈ sawFor S u g o, dotsOf σ.U d := by
    intro u d hd
    obtain ⟨h, hh, _, hd⟩ := mem_sawFor.mp hd
    rcases hd with rfl | hd
    · exact dots_cell (hI.st_U hh)
    · exact dots_saw (hI.st_U hh) hd
  refine ⟨?_, ?_, cellsN_allDot _ _ _ _ _, ?_, ?_, by intro e he; simp [cellsN] at he⟩
  · apply wf_union_of hI.wf
    · intro x hx y hy' hu hg ho hd hn
      rcases hn with hn | hn
      · -- x 是新的一格：有人看過它，不可能（號碼是新的）
        rw [(hy x hn).1] at hd
        rcases List.mem_append.mp hy' with hy' | hy'
        · exact absurd (dots_saw hy' hd) hfresh
        · rw [(hy y hy').2.2.2] at hd; exact absurd (sawOld _ _ hd) hfresh
      · obtain ⟨_, hyg, hyo, hys⟩ := hy y hn
        rw [hys] at hd ⊢
        rcases List.mem_append.mp hx with hx | hx
        · obtain ⟨h, hh, ⟨hhu, hhg, hho⟩, hd'⟩ := mem_sawFor.mp hd
          intro d hdx
          apply mem_sawFor.mpr
          rcases hd' with hd' | hd'
          · -- x 就是那一個頭（或它的另一份副本）
            obtain ⟨-, -, -, -, hsaw, -⟩ := bare_keys (hI.unique x hx h (hI.st_U hh) hd' (hu.trans hhu.symm))
            exact ⟨h, hh, ⟨hhu, hhg, hho⟩, Or.inr (hsaw ▸ hdx)⟩
          · exact ⟨h, hh, ⟨hhu, hhg, hho⟩, Or.inr (hI.wf.sawTrans x hx h (hI.st_U hh)
              (hu.trans hhu.symm) (hg.trans (hyg.trans hhg.symm)) (ho.trans (hyo.trans hho.symm)) hd' d hdx)⟩
        · rw [(hy x hx).1] at hd; exact absurd (sawOld _ _ hd) hfresh
    · intro x hx hd
      rw [(hy x hx).1, (hy x hx).2.2.2] at hd; exact hfresh (sawOld _ _ hd)
    · intro e he x _ hs hn
      rcases hn with hn | hn
      · simp [cellsN] at hn
      · rcases List.mem_append.mp he with he | he
        · have h1 : dotsOf σ.U x.dot := dots_seen he hs
          rw [(hy x hn).1] at h1; exact (hfresh h1).elim
        · simp [cellsN] at he
    · intro e he x _ hi hn
      rcases hn with hn | hn
      · simp [cellsN] at hn
      · rcases List.mem_append.mp he with he | he
        · have h1 : dotsOf σ.U x.dot := dots_item he hi
          rw [(hy x hn).1] at h1; exact (hfresh h1).elim
        · simp [cellsN] at he
  · intro d hd
    rcases hd with ⟨e, he, _⟩ | ⟨c, hc, hd⟩ | ⟨x, hx, _⟩
    · simp [cellsN] at he
    · rcases hd with hd | hd
      · exact Or.inl (hd.symm.trans (hy c hc).1)
      · rw [(hy c hc).2.2.2] at hd; exact Or.inr (sawOld _ _ hd)
    · simp [cellsN] at hx
  · intro c hc d hd
    obtain ⟨_, hcg, hco, hcs⟩ := hy c hc
    rw [hcs] at hd
    obtain ⟨h, hh, ⟨hhu, hhg, hho⟩, hd⟩ := mem_sawFor.mp hd
    rcases hd with rfl | hd
    · exact ⟨h, hI.st_U hh, rfl, hhu, hhg.trans hcg.symm, hho.trans hco.symm⟩
    · obtain ⟨z, hz, h1, h2, h3, h4⟩ := hI.sawHeld h (hI.st_U hh) d hd
      exact ⟨z, hz, h1, h2.trans hhu, h3.trans (hhg.trans hcg.symm), h4.trans (hho.trans hco.symm)⟩
  · intro x hx y hy' hu
    simp only [cellsN, List.mem_map] at hx hy'
    obtain ⟨f, hf, rfl⟩ := hx
    obtain ⟨f', hf', rfl⟩ := hy'
    rw [nodup_fst hnd hf hf' hu]

theorem write_core {σ : Sys} (hI : Core σ) (n : Node) (u : UnitName) (p : Payload) (two : Bool) :
    LocalCore σ n (writeN (σ.st n) (σ.newDot n) u p two) := by
  rw [writeN_eq]; exact cellsN_core hI n two 1 [(u, p)] (by simp)

theorem write_ok {σ : Sys} (hI : Inv σ) (n : Node) (u : UnitName) (p : Payload) (two : Bool) :
    LocalOK σ n (writeN (σ.st n) (σ.newDot n) u p two) := by
  refine { toLocalCore := write_core hI.toCore n u p two, closed := ?_ }
  intro c hc d hd
  simp only [writeN, List.mem_singleton] at hc; subst hc
  obtain ⟨h, hh, ⟨hhu, hhg, hho⟩, hd⟩ := mem_sawFor.mp hd
  rcases hd with rfl | hd
  · exact ⟨h, hI.st_R hh, rfl, hhu, hhg, hho⟩
  · obtain ⟨z, hz, h1, h2, h3, h4⟩ := hI.closed n h (hI.st_R hh) d hd
    exact ⟨z, hz, h1, h2.trans hhu, h3.trans hhg, h4.trans hho⟩

/-- 只加一個生命事件（兩則筆記的建立或永久刪除），它的 `seen` 是這一台握有的某些格收成的。 -/
theorem lifeN_core {σ : Sys} (hI : Core σ) (n : Node) (e : LifeEvent) (D : List Cell)
    (he : e.dot = σ.newDot n) (hseen : e.seen = dismissItems D) (hD : ∀ c ∈ D, c ∈ (σ.st n).cells)
    (hrec : e.life % 2 = 1 → e.life ≠ 1 → ∃ e' ∈ (σ.R n).lives, e'.life + 1 = e.life) :
    LocalCore σ n ⟨[e], [], []⟩ := by
  have hDU : ∀ c ∈ D, c ∈ σ.U.cells := fun c hc => hI.st_U (hD c hc)
  refine ⟨?_, ?_, ⟨fun e' h => by dsimp only at h; simp at h; rw [h, he], fun c h => by dsimp only at h; simp at h,
    fun x h => by dsimp only at h; simp at h⟩, fun c h => by dsimp only at h; simp at h,
    fun x h => by dsimp only at h; simp at h, fun e' h => by dsimp only at h; simp at h; subst h; exact hrec⟩
  · apply wf_union_of hI.wf
    · intro x _ y _ _ _ _ _ hn; dsimp only at hn; simp at hn
    · intro x hx; dsimp only at hx; simp at hx
    · intro e' he' x hx hs hn
      dsimp only at hx hn
      simp only [List.append_nil] at hx
      rcases hn with hn | hn
      · simp only [List.mem_singleton] at hn; subst hn
        rw [hseen] at hs ⊢
        exact hI.itemsClosed hDU hx hs
      · simp at hn
    · intro e' _ x hx _ hn; dsimp only at hn; simp at hn
  · intro d hd
    rcases hd with ⟨e', he', hd⟩ | ⟨c, hc, _⟩ | ⟨x, hx, _⟩
    · dsimp only at he'; simp only [List.mem_singleton] at he'; subst he'
      rcases hd with hd | ⟨p, hp, rfl⟩
      · exact Or.inl (hd.symm.trans he)
      · rw [hseen] at hp
        obtain ⟨c, hc, hp⟩ := mem_dismissItems.mp hp
        rcases hp with rfl | ⟨d, hd, rfl⟩
        · exact Or.inr (dots_cell (hDU c hc))
        · exact Or.inr (dots_saw (hDU c hc) hd)
    · dsimp only at hc; simp at hc
    · dsimp only at hx; simp at hx

theorem filter_held {S : State} {P : Cell → Prop} [DecidablePred P] :
    ∀ c ∈ S.cells.filter (fun c => decide (P c)), c ∈ S.cells := fun _ h => (List.mem_filter.mp h).1

theorem purge_core {σ : Sys} (hI : Core σ) (n : Node) (hal : alive (life (σ.st n))) :
    LocalCore σ n (purgeN (σ.st n) (σ.newDot n)) :=
  lifeN_core hI n _ _ rfl rfl filter_held (fun hodd _ => by unfold alive at hal; simp at hodd; omega)

theorem purge_ok {σ : Sys} (hI : Inv σ) (n : Node) (hal : alive (life (σ.st n))) :
    LocalOK σ n (purgeN (σ.st n) (σ.newDot n)) :=
  { toLocalCore := purge_core hI.toCore n hal, closed := by simp [purgeN] }

theorem create2_core {σ : Sys} (hI : Core σ) (n : Node) :
    LocalCore σ n (create2N (σ.st n) (σ.newDot n)) :=
  lifeN_core hI n _ [] rfl rfl (by simp) (fun hodd _ => by simp at hodd)

theorem purge2_core {σ : Sys} (hI : Core σ) (n : Node) :
    LocalCore σ n (purge2N (σ.st n) (σ.newDot n)) :=
  lifeN_core hI n _ _ rfl rfl filter_held (fun hodd _ => by simp at hodd)

theorem dismiss_core {σ : Sys} (hI : Core σ) (n : Node) (D : List Cell)
    (hD : ∀ c ∈ D, c ∈ rescue (σ.st n)) : LocalCore σ n (dismissN (σ.newDot n) D) := by
  have hDst : ∀ c ∈ D, c ∈ (σ.st n).cells := fun c hc =>
    (mem_norm_cells.mp (rescue_sub (hD c hc))).1
  have hDU : ∀ c ∈ D, c ∈ σ.U.cells := fun c hc => hI.st_U (hDst c hc)
  have hcells : (dismissN (σ.newDot n) D).cells = [] := rfl
  have hlives : (dismissN (σ.newDot n) D).lives = [] := rfl
  have hx0 : ∀ x ∈ (dismissN (σ.newDot n) D).dismissals, x = ⟨σ.newDot n, dismissItems D, 1⟩ := by
    intro x hx; simpa [dismissN] using hx
  refine ⟨?_, ?_, dismissN_allDot _ _, by simp [hcells], by simp [hcells], by simp [hlives]⟩
  · apply wf_union_of hI.wf
    · intro x _ y _ _ _ _ _ hn; simp [hcells] at hn
    · simp [hcells]
    · intro e _ x _ _ hn; simp [hcells, hlives] at hn
    · intro e he x hx hi hn
      simp only [hcells, List.append_nil] at hx
      rcases hn with hn | hn
      · rw [hx0 e hn] at hi ⊢
        exact hI.itemsClosed hDU hx hi
      · simp [hcells] at hn
  · intro d hd
    rcases hd with ⟨e, he, _⟩ | ⟨c, hc, _⟩ | ⟨x, hx, hd⟩
    · simp [hlives] at he
    · simp [hcells] at hc
    · rw [hx0 x hx] at hd
      rcases hd with hd | ⟨p, hp, rfl⟩
      · exact Or.inl hd.symm
      · obtain ⟨c, hc, hp⟩ := mem_dismissItems.mp hp
        rcases hp with rfl | ⟨d, hd, rfl⟩
        · exact Or.inr (dots_cell (hDU c hc))
        · exact Or.inr (dots_saw (hDU c hc) hd)

theorem dismiss_ok {σ : Sys} (hI : Inv σ) (n : Node) (D : List Cell)
    (hD : ∀ c ∈ D, c ∈ rescue (σ.st n)) : LocalOK σ n (dismissN (σ.newDot n) D) :=
  { toLocalCore := dismiss_core hI.toCore n D hD, closed := by simp [dismissN] }

/-! ## 送達保持不變條件 -/

theorem union_of_sub {A B : State} (h : Sub A B) : union A B ≈ₛ B := by
  refine ⟨fun e => ?_, fun c => ?_, fun x => ?_⟩ <;>
    simp only [union_lives, union_cells, union_dismissals, List.mem_append]
  · exact ⟨fun h' => h'.elim (h.1 e) id, Or.inr⟩
  · exact ⟨fun h' => h'.elim (h.2.1 c) id, Or.inr⟩
  · exact ⟨fun h' => h'.elim (h.2.2 x) id, Or.inr⟩

/-- 收件的一方收到的 `R` 只會變多。 -/
theorem deliver_R_grows (σ : Sys) (m n k : Node) : Sub (σ.R k) ((σ.deliver m n).R k) := by
  by_cases hk : k = m
  · subst hk; simp only [Sys.deliver, upd_same]; exact sub_union_left _ _
  · simp only [Sys.deliver, upd_other _ _ hk]; exact Sub.refl _

theorem deliver_core {σ : Sys} (hI : Core σ) (m n : Node) : Core (σ.deliver m n) := by
  constructor
  · exact hI.wf
  · intro k
    by_cases hk : k = m
    · subst hk; simp only [Sys.deliver, upd_same]; exact union_sub (hI.sub k) (hI.sub n)
    · simp only [Sys.deliver, upd_other _ _ hk]; exact hI.sub k
  · intro k
    by_cases hk : k = m
    · subst hk
      simp only [Sys.deliver, upd_same, merge]
      have h1 : norm (union (σ.st k) (σ.st n)) ≈ₛ norm (union (norm (σ.R k)) (norm (σ.R n))) :=
        norm_congr (union_congr (hI.st k) (hI.st n))
      exact h1.trans ((absorb hI.wf (hI.sub n)).trans (absorb_left hI.wf (hI.sub k)))
    · simp only [Sys.deliver, upd_other _ _ hk]; exact hI.st k
  · exact hI.fresh
  · exact hI.unique
  · exact hI.sawHeld
  · intro e he hodd hne
    obtain ⟨e', he', h1⟩ := hI.recreateAt e he hodd hne
    exact ⟨e', (deliver_R_grows σ m n _).1 e' he', h1⟩
  · exact hI.pos
  · exact hI.nextPos

theorem deliver_inv {σ : Sys} (hI : Inv σ) (m n : Node) : Inv (σ.deliver m n) := by
  refine { toCore := deliver_core hI.toCore m n, closed := ?_, together := ?_, recreate := ?_ }
  · intro k c hc d hd
    by_cases hk : k = m
    · subst hk
      simp only [Sys.deliver, upd_same, union_cells, List.mem_append] at hc ⊢
      rcases hc with hc | hc
      · obtain ⟨z, hz, h1⟩ := hI.closed k c hc d hd; exact ⟨z, Or.inl hz, h1⟩
      · obtain ⟨z, hz, h1⟩ := hI.closed n c hc d hd; exact ⟨z, Or.inr hz, h1⟩
    · simp only [Sys.deliver, upd_other _ _ hk] at hc ⊢; exact hI.closed k c hc d hd
  · intro k c hc z hz hzc
    by_cases hk : k = m
    · subst hk
      simp only [Sys.deliver, upd_same, union_cells, List.mem_append] at hc ⊢
      rcases hc with hc | hc
      · exact Or.inl (hI.together k c hc z hz hzc)
      · exact Or.inr (hI.together n c hc z hz hzc)
    · simp only [Sys.deliver, upd_other _ _ hk] at hc ⊢; exact hI.together k c hc z hz hzc
  · intro k e he hodd hne
    by_cases hk : k = m
    · subst hk
      simp only [Sys.deliver, upd_same, union_lives, List.mem_append] at he ⊢
      rcases he with he | he
      · obtain ⟨e', he', h1⟩ := hI.recreate k e he hodd hne; exact ⟨e', Or.inl he', h1⟩
      · obtain ⟨e', he', h1⟩ := hI.recreate n e he hodd hne; exact ⟨e', Or.inr he', h1⟩
    · simp only [Sys.deliver, upd_other _ _ hk] at he ⊢; exact hI.recreate k e he hodd hne

theorem init_core : Core Sys.init := by
  refine ⟨⟨?_, ?_, ?_, ?_⟩, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩ <;>
    simp [Sys.init, State.empty, dotsOf, Sub, Same, norm]

theorem init_inv : Inv Sys.init :=
  { toCore := init_core, closed := by simp [Sys.init, State.empty],
    together := by simp [Sys.init, State.empty], recreate := by simp [Sys.init, State.empty] }

theorem step_inv {σ σ' : Sys} (hI : Inv σ) (h : Step σ σ') : Inv σ' := by
  cases h with
  | create n fields _ hnd => exact localOp_inv hI (create_ok hI n fields hnd)
  | write n u p two _ _ => exact localOp_inv hI (write_ok hI n u p two)
  | purge n hal => exact localOp_inv hI (purge_ok hI n hal)
  | create2 n _ => exact localOp_inv hI { toLocalCore := create2_core hI.toCore n, closed := by simp [create2N] }
  | purge2 n _ => exact localOp_inv hI { toLocalCore := purge2_core hI.toCore n, closed := by simp [purge2N] }
  | dismiss n D hD => exact localOp_inv hI (dismiss_ok hI n D hD)
  | deliver m n => exact deliver_inv hI m n

/-- 由操作與送達走得到的每一個系統，都滿足不變條件（所以 `WF` 成立）。 -/
theorem inv_reachable {σ : Sys} (h : Reachable σ) : Inv σ := by
  induction h with
  | init => exact init_inv
  | step _ hs ih => exact step_inv ih hs

/-- 每一步之後，每一台收到過的只會變多，宇宙也只會變大。 -/
theorem step_grows {σ σ' : Sys} (h : Step σ σ') : Sub σ.U σ'.U ∧ ∀ m, Sub (σ.R m) (σ'.R m) := by
  have loc : ∀ n N, Sub σ.U (σ.localOp n N).U ∧ ∀ m, Sub (σ.R m) ((σ.localOp n N).R m) := by
    intro n N
    refine ⟨sub_union_left _ _, fun m => ?_⟩
    by_cases hm : m = n
    · subst hm; simp only [Sys.localOp, upd_same]; exact sub_union_left _ _
    · simp only [Sys.localOp, upd_other _ _ hm]; exact Sub.refl _
  cases h with
  | create n fields _ _ => exact loc _ _
  | write n u p two _ _ => exact loc _ _
  | purge n _ => exact loc _ _
  | create2 n _ => exact loc _ _
  | purge2 n _ => exact loc _ _
  | dismiss n D _ => exact loc _ _
  | deliver m n =>
    refine ⟨Sub.refl _, fun k => ?_⟩
    by_cases hk : k = m
    · subst hk; simp only [Sys.deliver, upd_same]; exact sub_union_left _ _
    · simp only [Sys.deliver, upd_other _ _ hk]; exact Sub.refl _

/-- 走得到的狀態已正規化：每一格都沒被取代、沒被結束。 -/
theorem Core.st_normal {σ : Sys} (hI : Core σ) (k : Node) {c : Cell} (hc : c ∈ (σ.st k).cells) :
    ¬ superseded (σ.st k) c ∧ ¬ ended (σ.st k) c ∧ ¬ shadowed (σ.st k) c := by
  obtain ⟨_, hns, hne, hsh⟩ := mem_norm_cells.mp (hI.st_cells hc)
  refine ⟨fun hs => hns (superseded_mono (fun x hx => hI.st_R hx) hs), fun he => hne ?_,
    fun hs => hsh (shadowed_mono (fun x hx => hI.st_R hx) hs)⟩
  exact ended_mono (fun e he => ((hI.st k).1 e).mp he) (fun x hx => ((hI.st k).2.2 x).mp hx) he

/-! ## 零步或多步 -/

/-- 從 σ 走到 σ'（零步或多步，任何台、任何操作與送達）。 -/
inductive Future : Sys → Sys → Prop
  | refl (σ : Sys) : Future σ σ
  | step {σ σ' σ'' : Sys} : Future σ σ' → Step σ' σ'' → Future σ σ''

theorem Future.reachable {σ σ' : Sys} (h : Reachable σ) (hf : Future σ σ') : Reachable σ' := by
  induction hf with
  | refl => exact h
  | step _ hs ih => exact Reachable.step ih hs

theorem Future.grows {σ σ' : Sys} (hf : Future σ σ') (m : Node) : Sub (σ.R m) (σ'.R m) := by
  induction hf with
  | refl => exact Sub.refl _
  | step _ hs ih => exact ih.trans ((step_grows hs).2 m)

/-- 一台的代數紀錄只會變多。 -/
theorem Future.lives_grow {σ σ' : Sys} (h : Reachable σ) (hf : Future σ σ') (n : Node) :
    ∀ e ∈ (σ.st n).lives, e ∈ (σ'.st n).lives := by
  have hI := inv_reachable h
  have hI' := inv_reachable (hf.reachable h)
  intro e he
  have h1 : e ∈ (σ.R n).lives := ((hI.st n).1 e).mp he
  exact ((hI'.st n).1 e).mpr ((hf.grows n).1 e h1)

/-! ## 定理 5 的系統版 -/

/-- 定理 5a（系統版）：第 n 台在 σ 時已經知道「刪的人看過 c」，之後不管走幾步（任何台的操作、任何送達），
c 都不會出現在這一台的頭、救回清單或待顯示裡。 -/
theorem seen_stays_gone {σ σ' : Sys} (h : Reachable σ) (hf : Future σ σ') (n : Node) (c : Cell)
    (hs : inSeen (σ.st n) c.gen (c.dot, c.unit)) :
    (∀ u, c ∉ heads (σ'.st n) u) ∧ c ∉ rescue (σ'.st n) ∧ c ∉ pending (σ'.st n) :=
  seen_is_gone _ c (inSeen_mono (hf.lives_grow h n) hs)

/-- 定理 5b（系統版）：第 n 台收到過的一格 c（`σ.R n` 含已經被正規化拿掉的），它那一代（這一列的，或掛著的第二則筆記的）
在這一台已經死了、刪的人沒看過**這一格**、這一格也沒被按掉：c 本身（或同一筆寫入有值的那份副本）在這一台的救回清單裡，
要嘛被一個在救回清單裡、同一欄位同一代、看過它的格蓋住。沒有「沒被取代」的例外：沒有東西無聲消失。 -/
theorem Core.received_unseen_is_rescued {σ : Sys} (hI : Core σ) (n : Node) (c : Cell)
    (hc : c ∈ (σ.R n).cells) (hdead : dead (σ.st n) c.gen ∨ dead2 (σ.st n) c.genOther)
    (hns : ¬ inSeen (σ.st n) c.gen (c.dot, c.unit))
    (hns2 : ¬ inSeen2 (σ.st n) c.genOther (c.dot, c.unit))
    (hnd : ¬ dismissed (σ.st n) (c.dot, c.unit)) :
    (∃ c' ∈ rescue (σ.st n), c'.bare = c.bare) ∨
      ∃ h ∈ rescue (σ.st n), h.unit = c.unit ∧ h.gen = c.gen ∧ h.genOther = c.genOther ∧ c.dot ∈ h.saw := by
  have hRU : ∀ x ∈ (σ.R n).cells, x ∈ σ.U.cells := (hI.sub n).2.1
  have hstU := hI.st_sub n
  have toSt : ∀ e ∈ (σ.R n).lives, e ∈ (σ.st n).lives := fun e he => ((hI.st n).1 e).mpr he
  have toStD : ∀ y ∈ (σ.R n).dismissals, y ∈ (σ.st n).dismissals := fun y hy => ((hI.st n).2.2 y).mpr hy
  -- 收到過、沒被取代、不是被蓋住的無值副本、和 c 同一代、沒被看過也沒被按掉的格，一定在救回清單裡
  have toRescue : ∀ x ∈ (σ.R n).cells, ¬ superseded (σ.R n) x → ¬ shadowed (σ.R n) x →
      x.gen = c.gen → x.genOther = c.genOther →
      ¬ inSeen (σ.st n) x.gen (x.dot, x.unit) → ¬ inSeen2 (σ.st n) x.genOther (x.dot, x.unit) →
      ¬ dismissed (σ.st n) (x.dot, x.unit) → x ∈ rescue (σ.st n) := by
    intro x hx hsx hshx hg ho hs hs2 hdm
    have hne : ¬ ended (σ.R n) x := by
      rintro (⟨_, h1 | h1⟩ | ⟨_, h1 | h1⟩)
      · exact hs (inSeen_mono toSt h1)
      · exact hdm (dismissed_mono toStD h1)
      · exact hs2 (inSeen2_mono toSt h1)
      · exact hdm (dismissed_mono toStD h1)
    have hxst : x ∈ (σ.st n).cells :=
      ((hI.st n).2.1 x).mpr (mem_norm_cells.mpr ⟨hx, hsx, hne, hshx⟩)
    have hnorm := hI.st_normal n hxst
    exact List.mem_filter.mpr ⟨mem_norm_cells.mpr ⟨hxst, hnorm.1, hnorm.2.1, hnorm.2.2⟩,
      by rw [hg, ho]; simpa using hdead⟩
  by_cases hsup : superseded (σ.R n) c
  · obtain ⟨h', hh, hu, hg, ho, hdot, hns', hsh'⟩ := descent hI.wf hRU hsup
    refine Or.inr ⟨h', toRescue h' hh hns' hsh' hg ho ?_ ?_ ?_, hu, hg, ho, hdot⟩
    · rintro ⟨e, he, hl, hin⟩
      have := hI.wf.seenClosed e (hstU.1 e he) h' (hRU h' hh) hin c.dot hdot
      rw [hu] at this
      exact hns ⟨e, he, by rw [hl, hg], this⟩
    · rintro ⟨e, he, hl, hin⟩
      have := hI.wf.seenClosed e (hstU.1 e he) h' (hRU h' hh) hin c.dot hdot
      rw [hu] at this
      exact hns2 ⟨e, he, by rw [hl, ho], this⟩
    · rintro ⟨x, hx, hi⟩
      have := hI.wf.dismissClosed x (hstU.2.2 x hx) h' (hRU h' hh) hi c.dot hdot
      rw [hu] at this
      exact hnd ⟨x, hx, this⟩
  · by_cases hsh : shadowed (σ.R n) c
    · -- c 是沒有值的副本、有值的那份也收到了：看有值的那份
      obtain ⟨_, c', hc', hv, hb⟩ := hsh
      obtain ⟨hd, hu, hg, ho, -⟩ := bare_keys hb
      refine Or.inl ⟨c', toRescue c' hc' (fun hs => hsup ((superseded_bare hb).mp hs))
        (fun hs => by rw [hs.1] at hv; exact Bool.noConfusion hv) hg ho ?_ ?_ ?_, hb⟩
      · rw [hg, hd, hu]; exact hns
      · rw [ho, hd, hu]; exact hns2
      · rw [hd, hu]; exact hnd
    · exact Or.inl ⟨c, toRescue c hc hsup hsh rfl rfl hns hns2 hnd, rfl⟩

theorem received_unseen_is_rescued {σ : Sys} (h : Reachable σ) (n : Node) (c : Cell)
    (hc : c ∈ (σ.R n).cells) (hdead : dead (σ.st n) c.gen ∨ dead2 (σ.st n) c.genOther)
    (hns : ¬ inSeen (σ.st n) c.gen (c.dot, c.unit))
    (hns2 : ¬ inSeen2 (σ.st n) c.genOther (c.dot, c.unit))
    (hnd : ¬ dismissed (σ.st n) (c.dot, c.unit)) :
    (∃ c' ∈ rescue (σ.st n), c'.bare = c.bare) ∨
      ∃ h ∈ rescue (σ.st n), h.unit = c.unit ∧ h.gen = c.gen ∧ h.genOther = c.genOther ∧ c.dot ∈ h.saw :=
  (inv_reachable h).received_unseen_is_rescued n c hc hdead hns hns2 hnd

/-! ## 定理 -/

/-- 定理 1c（在系統裡）：任何一個走得到的系統裡，任三台的狀態合併滿足結合律。 -/
theorem merge_assoc_reachable {σ : Sys} (h : Reachable σ) (a b c : Node) :
    merge (merge (σ.st a) (σ.st b)) (σ.st c) ≈ₛ merge (σ.st a) (merge (σ.st b) (σ.st c)) :=
  let hI := inv_reachable h
  merge_assoc hI.wf (hI.st_sub a) (hI.st_sub b) (hI.st_sub c)

/-- 定理 1b（在系統裡）：任何一台的狀態都已正規化，所以收到自己兩次不變。 -/
theorem Core.merge_idem_st {σ : Sys} (hI : Core σ) (n : Node) :
    merge (σ.st n) (σ.st n) ≈ₛ σ.st n := by
  apply merge_idem
  exact (norm_congr (hI.st n)).trans ((norm_norm hI.wf (hI.sub n)).trans (hI.st n).symm)

theorem merge_idem_reachable {σ : Sys} (h : Reachable σ) (n : Node) :
    merge (σ.st n) (σ.st n) ≈ₛ σ.st n :=
  (inv_reachable h).merge_idem_st n

/-- 定理 2 的核心：前後兩個系統都滿足 `Core`、宇宙與第 m 台收到過的都只變多，舊的狀態就被新的吸收。 -/
theorem Core.inflates {σ σ' : Sys} (hI : Core σ) (hI' : Core σ') (hU : Sub σ.U σ'.U) (m : Node)
    (hR : Sub (σ.R m) (σ'.R m)) : merge (σ.st m) (σ'.st m) ≈ₛ σ'.st m := by
  have hRm : Sub (σ.R m) σ'.U := (hI.sub m).trans hU
  unfold merge
  have h1 : norm (union (σ.st m) (σ'.st m)) ≈ₛ norm (union (norm (σ.R m)) (norm (σ'.R m))) :=
    norm_congr (union_congr (hI.st m) (hI'.st m))
  have h2 := absorb (X := norm (σ.R m)) hI'.wf (hI'.sub m)
  have h3 := absorb_left (X := σ'.R m) hI'.wf hRm
  exact h1.trans (h2.trans (h3.trans ((norm_congr (union_of_sub hR)).trans (hI'.st m).symm)))

/-- 定理 2：任何一步（本機操作或送達）之後，把舊的自己和新的自己合起來，得到新的自己。 -/
theorem step_inflates {σ σ' : Sys} (h : Reachable σ) (hs : Step σ σ') (m : Node) :
    merge (σ.st m) (σ'.st m) ≈ₛ σ'.st m :=
  (inv_reachable h).inflates (inv_reachable (Reachable.step h hs)).toCore (step_grows hs).1 m
    ((step_grows hs).2 m)

/-- 定理 3：收斂。任何台數、任何操作與送達順序（重複送、不照先後送都算），
兩台收到過的是同一批，它們的狀態就相同。 -/
theorem Core.convergence {σ : Sys} (hI : Core σ) (m n : Node) (hR : σ.R m ≈ₛ σ.R n) :
    σ.st m ≈ₛ σ.st n :=
  (hI.st m).trans ((norm_congr hR).trans (hI.st n).symm)

theorem convergence {σ : Sys} (h : Reachable σ) (m n : Node) (hR : σ.R m ≈ₛ σ.R n) :
    σ.st m ≈ₛ σ.st n :=
  (inv_reachable h).convergence m n hR

/-- 定理 6：被永久刪除的不會復活。第 g 代死了、這一台現在又看到它存在，就一定有一次代數大於 2g 的建立，
而且這一台也握有建立它的那一台當時的代數所對應的紀錄（代數 ≥ 2g，即「第 g 代已死」那一側）：
也就是建立是在已經知道第 g 代被刪的狀態上做的。 -/
theorem no_resurrection {σ : Sys} (h : Reachable σ) (n : Node) (g : Nat) (hg : 1 ≤ g)
    (hd : dead (σ.st n) g) (hx : existsNow (σ.st n)) :
    ∃ e ∈ (σ.st n).lives, e.life % 2 = 1 ∧ 2 * g < e.life ∧
      ∃ e' ∈ (σ.st n).lives, e'.life + 1 = e.life ∧ 2 * g ≤ e'.life := by
  have hI := inv_reachable h
  obtain ⟨e, he, hodd, hlt, _⟩ := alive_after_dead _ g hd hx
  have heR : e ∈ (σ.R n).lives := ((hI.st n).1 e).mp he
  obtain ⟨e', he', hl⟩ := hI.recreate n e heR hodd (by omega)
  exact ⟨e, he, hodd, hlt, e', ((hI.st n).1 e').mpr he', hl, by omega⟩

/-! ## 定理 3 的操作版 -/

/-- 定理 3 的操作版：第 m 台收到第 n 台、第 n 台再收到第 m 台（中間沒有別的操作），兩台的狀態就相同。
不需要讀 `R`：前提只有「誰送給誰」。 -/
theorem convergence_after_exchange {σ : Sys} (h : Reachable σ) (m n : Node) :
    ((σ.deliver m n).deliver n m).st m ≈ₛ ((σ.deliver m n).deliver n m).st n := by
  by_cases hmn : m = n
  · subst hmn; exact Same.refl _
  have h1 : Reachable (σ.deliver m n) := Reachable.step h (Step.deliver σ m n)
  have h2 : Reachable ((σ.deliver m n).deliver n m) := Reachable.step h1 (Step.deliver _ n m)
  apply convergence h2
  have hnm : n ≠ m := fun e => hmn e.symm
  simp only [Sys.deliver, upd_same, upd_other _ _ hmn, upd_other _ _ hnm]
  have shuffle : ∀ {p q : Prop}, (p ∨ q) ↔ (q ∨ p ∨ q) := fun {p q} =>
    ⟨fun h => h.elim (fun h => Or.inr (Or.inl h)) Or.inl,
     fun h => h.elim Or.inr id⟩
  refine ⟨fun e => ?_, fun c => ?_, fun x => ?_⟩ <;>
    simp only [union_lives, union_cells, union_dismissals, List.mem_append] <;> exact shuffle

end Onden
