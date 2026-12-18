/-
部分送達的系統模型（提案第 2.11 節「送達的前提」）：送達的單位是**元素**（一個 `LifeEvent`、一個 `Cell`、
一個 `DismissEvent`），任何元素的子集合、任何先後、重複送都可以。一台可能先收到一格、後收到它看過的那幾格；
同一個號碼（一筆交易）的幾格可能分開到；可能先收到建立的欄位、後收到建立本身（`pending`）；
可能先收到重建、後收到它建在其上的刪除。

這裡的一步是 `System.lean` 的任何一步（本機操作、整份送達），加上兩種：
* `part`：第 m 台收到第 n 台收到過的**任意一部分**元素（`P ⊆ R n`；轉送台、重送、晚到都由此組成）；
* `writes`：一筆交易寫好幾個欄位（同一個號碼好幾格，例如改名），讓「同一個號碼的幾格分開到」不只發生在建立。

不變條件只用 `System.lean` 的 `Core`（不含只在整份送達下成立的 `closed`、`together`、逐台的 `recreate`）。
定理 1–6 在這裡重證（多數直接用 `Core` 版的引理）；性質 7（壓實）還是只在整份送達下證（`Compaction.lean`）。
-/
import Onden.System

namespace Onden

/-! ## 一步 -/

/-- 第 m 台收到 `P` 這些元素（某一台收到過的任意一部分），照樣 `merge`。 -/
def Sys.deliverPart (σ : Sys) (m : Node) (P : State) : Sys :=
  { σ with R := upd σ.R m (union (σ.R m) P), st := upd σ.st m (merge (σ.st m) P) }

/-- `P` 的格子去掉值的副本。清空的格子是墓碑，本來就說了它寫的是什麼，照原樣送（實作不把墓碑做成沒有值的副本：`unit.ts` `rejectReason`）。 -/
def keptCopy (c : Cell) : Cell := if c.deleted then c else c.bare
def bareOf (P : State) : State := ⟨[], P.cells.map keptCopy, []⟩

theorem keptCopy_bare (c : Cell) : (keptCopy c).bare = c.bare := by
  unfold keptCopy; split <;> rfl

/-- 第 m 台收到 `P` 那幾格**沒有值的副本**（一台留著標記、沒留值，再把它送出去：實作的 `kept` 沒有值）。
副本只為了證明記進宇宙（它和原本是同一筆寫入）。 -/
def Sys.deliverKept (σ : Sys) (m : Node) (P : State) : Sys :=
  { σ with U := union σ.U (bareOf P), R := upd σ.R m (union (σ.R m) (bareOf P)),
           st := upd σ.st m (merge (σ.st m) (bareOf P)) }

inductive PStep : Sys → Sys → Prop
  /-- 整份送達系統的每一步（本機操作與整份送達）。 -/
  | step {σ σ' : Sys} : Step σ σ' → PStep σ σ'
  /-- 一筆交易寫好幾個欄位。 -/
  | writes (σ : Sys) (n : Node) (fields : List (UnitName × Payload)) :
      alive (life (σ.st n)) → (fields.map Prod.fst).Nodup →
      PStep σ (σ.localOp n (writesN (σ.st n) (σ.newDot n) fields))
  /-- 第 m 台收到第 n 台收到過的任意一部分。 -/
  | part (σ : Sys) (m n : Node) (P : State) : Sub P (σ.R n) → PStep σ (σ.deliverPart m P)
  /-- 第 m 台收到第 n 台收到過的某些格的沒有值的副本。 -/
  | kept (σ : Sys) (m n : Node) (P : State) : Sub P (σ.R n) → PStep σ (σ.deliverKept m P)

inductive PReachable : Sys → Prop
  | init : PReachable Sys.init
  | step {σ σ' : Sys} : PReachable σ → PStep σ σ' → PReachable σ'

/-- 從 σ 走到 σ'（零步或多步）。 -/
inductive PFuture : Sys → Sys → Prop
  | refl (σ : Sys) : PFuture σ σ
  | step {σ σ' σ'' : Sys} : PFuture σ σ' → PStep σ' σ'' → PFuture σ σ''

/-- 整份送達是部分送達的特例：整份送達走得到的，這裡也走得到。 -/
theorem reachable_preachable {σ : Sys} (h : Reachable σ) : PReachable σ := by
  induction h with
  | init => exact PReachable.init
  | step _ hs ih => exact PReachable.step ih (PStep.step hs)

/-! ## 不變條件 -/

theorem writes_core {σ : Sys} (hI : Core σ) (n : Node) (fields : List (UnitName × Payload))
    (hnd : (fields.map Prod.fst).Nodup) :
    LocalCore σ n (writesN (σ.st n) (σ.newDot n) fields) := by
  rw [writesN_eq]; exact cellsN_core hI n false _ fields hnd

theorem deliverPart_R_grows (σ : Sys) (m : Node) (P : State) (k : Node) :
    Sub (σ.R k) ((σ.deliverPart m P).R k) := by
  by_cases hk : k = m
  · subst hk; simp only [Sys.deliverPart, upd_same]; exact sub_union_left _ _
  · simp only [Sys.deliverPart, upd_other _ _ hk]; exact Sub.refl _

/-- 收到任意一部分，`Core` 保持。關鍵是第三條：狀態＝收到過的全部正規化，靠 `absorb`（`merge` 是 join），
不靠收到的東西因果封閉。 -/
theorem deliverPart_core {σ : Sys} (hI : Core σ) (m : Node) (P : State) (hP : Sub P σ.U) :
    Core (σ.deliverPart m P) := by
  constructor
  · exact hI.wf
  · intro k
    by_cases hk : k = m
    · subst hk; simp only [Sys.deliverPart, upd_same]; exact union_sub (hI.sub k) hP
    · simp only [Sys.deliverPart, upd_other _ _ hk]; exact hI.sub k
  · intro k
    by_cases hk : k = m
    · subst hk
      simp only [Sys.deliverPart, upd_same, merge]
      exact (norm_congr (union_congr (hI.st k) (Same.refl P))).trans (absorb_left hI.wf (hI.sub k))
    · simp only [Sys.deliverPart, upd_other _ _ hk]; exact hI.st k
  · exact hI.fresh
  · exact hI.unique
  · exact hI.sawHeld
  · intro e he hodd hne
    obtain ⟨e', he', h1⟩ := hI.recreateAt e he hodd hne
    exact ⟨e', (deliverPart_R_grows σ m P _).1 e' he', h1⟩
  · exact hI.pos
  · exact hI.nextPos

/-- 宇宙多了一些副本（每一份都有同一筆寫入的另一份在宇宙裡），`WF` 照舊。 -/
theorem wf_union_twins {U B : State} (hU : WF U) (hBl : B.lives = []) (hBd : B.dismissals = [])
    (hB : ∀ b ∈ B.cells, ∃ c ∈ U.cells, c.bare = b.bare) : WF (union U B) := by
  have twin : ∀ x ∈ (union U B).cells, ∃ x0 ∈ U.cells, x0.bare = x.bare := by
    intro x hx
    rcases List.mem_append.mp hx with hx | hx
    · exact ⟨x, hx, rfl⟩
    · exact hB x hx
  have lv : ∀ e ∈ (union U B).lives, e ∈ U.lives := by
    intro e he; rcases List.mem_append.mp he with he | he; exact he; simp [hBl] at he
  have dv : ∀ e ∈ (union U B).dismissals, e ∈ U.dismissals := by
    intro e he; rcases List.mem_append.mp he with he | he; exact he; simp [hBd] at he
  constructor
  · intro x hx y hy hu hg ho hd
    obtain ⟨x0, hx0, hbx⟩ := twin x hx
    obtain ⟨y0, hy0, hby⟩ := twin y hy
    obtain ⟨hxd, hxu, hxg, hxo, hxs, -⟩ := bare_keys hbx
    obtain ⟨-, hyu, hyg, hyo, hys, -⟩ := bare_keys hby
    intro d hdx
    rw [← hys]
    exact hU.sawTrans x0 hx0 y0 hy0 (by rw [hxu, hyu]; exact hu) (by rw [hxg, hyg]; exact hg)
      (by rw [hxo, hyo]; exact ho) (by rw [hxd, hys]; exact hd) d (by rw [hxs]; exact hdx)
  · intro x hx
    obtain ⟨x0, hx0, hbx⟩ := twin x hx
    obtain ⟨hxd, -, -, -, hxs, -⟩ := bare_keys hbx
    rw [← hxd, ← hxs]; exact hU.acyclic x0 hx0
  · intro e he x hx hs
    obtain ⟨x0, hx0, hbx⟩ := twin x hx
    obtain ⟨hxd, hxu, -, -, hxs, -⟩ := bare_keys hbx
    intro d hdx
    rw [← hxu]
    exact hU.seenClosed e (lv e he) x0 hx0 (by rw [hxd, hxu]; exact hs) d (by rw [hxs]; exact hdx)
  · intro e he x hx hi
    obtain ⟨x0, hx0, hbx⟩ := twin x hx
    obtain ⟨hxd, hxu, -, -, hxs, -⟩ := bare_keys hbx
    intro d hdx
    rw [← hxu]
    exact hU.dismissClosed e (dv e he) x0 hx0 (by rw [hxd, hxu]; exact hi) d (by rw [hxs]; exact hdx)

theorem deliverKept_R_grows (σ : Sys) (m : Node) (P : State) (k : Node) :
    Sub (σ.R k) ((σ.deliverKept m P).R k) := by
  by_cases hk : k = m
  · subst hk; simp only [Sys.deliverKept, upd_same]; exact sub_union_left _ _
  · simp only [Sys.deliverKept, upd_other _ _ hk]; exact Sub.refl _

/-- 收到沒有值的副本，`Core` 保持：副本和原本只差在值，`norm` 在兩份都在時留有值的那份。 -/
theorem deliverKept_core {σ : Sys} (hI : Core σ) (m : Node) (P : State) (hP : Sub P σ.U) :
    Core (σ.deliverKept m P) := by
  have hB : ∀ b ∈ (bareOf P).cells, ∃ c ∈ σ.U.cells, c.bare = b.bare := by
    intro b hb
    simp only [bareOf, List.mem_map] at hb
    obtain ⟨c, hc, rfl⟩ := hb
    exact ⟨c, hP.2.1 c hc, (keptCopy_bare c).symm⟩
  have twin : ∀ x ∈ (union σ.U (bareOf P)).cells, ∃ x0 ∈ σ.U.cells, x0.bare = x.bare := by
    intro x hx
    rcases List.mem_append.mp hx with hx | hx
    · exact ⟨x, hx, rfl⟩
    · exact hB x hx
  have hwf : WF (union σ.U (bareOf P)) := wf_union_twins hI.wf rfl rfl hB
  have hUU : Sub σ.U (union σ.U (bareOf P)) := sub_union_left _ _
  have dotsOld : ∀ d, dotsOf (union σ.U (bareOf P)) d → dotsOf σ.U d := by
    intro d hd
    rcases dotsOf_union hd with hd | hd
    · exact hd
    · rcases hd with ⟨e, he, _⟩ | ⟨c, hc, hd⟩ | ⟨x, hx, _⟩
      · simp [bareOf] at he
      · obtain ⟨c0, hc0, hb⟩ := hB c hc
        obtain ⟨hd0, -, -, -, hs0, -⟩ := bare_keys hb
        rcases hd with hd | hd
        · rw [← hd, ← hd0]; exact dots_cell hc0
        · rw [← hs0] at hd; exact dots_saw hc0 hd
      · simp [bareOf] at hx
  constructor
  · exact hwf
  · intro k
    by_cases hk : k = m
    · subst hk; simp only [Sys.deliverKept, upd_same]
      exact union_sub ((hI.sub k).trans hUU) (sub_union_right _ _)
    · simp only [Sys.deliverKept, upd_other _ _ hk]; exact (hI.sub k).trans hUU
  · intro k
    by_cases hk : k = m
    · subst hk
      simp only [Sys.deliverKept, upd_same, merge]
      exact (norm_congr (union_congr (hI.st k) (Same.refl _))).trans
        (absorb_left hwf ((hI.sub k).trans hUU))
    · simp only [Sys.deliverKept, upd_other _ _ hk]; exact hI.st k
  · intro d hd; exact hI.fresh d (dotsOld d hd)
  · intro x hx y hy hd hu
    obtain ⟨x0, hx0, hbx⟩ := twin x hx
    obtain ⟨y0, hy0, hby⟩ := twin y hy
    obtain ⟨hxd, hxu, -⟩ := bare_keys hbx
    obtain ⟨hyd, hyu, -⟩ := bare_keys hby
    rw [← hbx, ← hby]
    exact hI.unique x0 hx0 y0 hy0 (by rw [hxd, hyd]; exact hd) (by rw [hxu, hyu]; exact hu)
  · intro c hc d hd
    obtain ⟨c0, hc0, hb⟩ := twin c hc
    obtain ⟨-, hu, hg, ho, hs, -⟩ := bare_keys hb
    obtain ⟨z, hz, h1, h2, h3, h4⟩ := hI.sawHeld c0 hc0 d (by rw [hs]; exact hd)
    exact ⟨z, hUU.2.1 z hz, h1, h2.trans hu, h3.trans hg, h4.trans ho⟩
  · intro e he hodd hne
    have he' : e ∈ σ.U.lives := by
      rcases List.mem_append.mp he with he | he; exact he; simp [bareOf] at he
    obtain ⟨e', he', h1⟩ := hI.recreateAt e he' hodd hne
    exact ⟨e', (deliverKept_R_grows σ m P _).1 e' he', h1⟩
  · intro d hd; exact hI.pos d (dotsOld d hd)
  · exact hI.nextPos

theorem step_core {σ σ' : Sys} (hI : Core σ) (h : Step σ σ') : Core σ' := by
  cases h with
  | create n fields _ hnd => exact localOp_core hI (create_core hI n fields hnd)
  | write n u p two _ _ => exact localOp_core hI (write_core hI n u p two)
  | purge n hal => exact localOp_core hI (purge_core hI n hal)
  | create2 n _ => exact localOp_core hI (create2_core hI n)
  | purge2 n _ => exact localOp_core hI (purge2_core hI n)
  | dismiss n D hD => exact localOp_core hI (dismiss_core hI n D hD)
  | deliver m n => exact deliver_core hI m n

theorem pstep_core {σ σ' : Sys} (hI : Core σ) (h : PStep σ σ') : Core σ' := by
  cases h with
  | step hs => exact step_core hI hs
  | writes n fields _ hnd => exact localOp_core hI (writes_core hI n fields hnd)
  | part m n P hP => exact deliverPart_core hI m P (hP.trans (hI.sub n))
  | kept m n P hP => exact deliverKept_core hI m P (hP.trans (hI.sub n))

/-- 共同的前提（部分送達版）：走得到的每一個系統都滿足 `Core`（所以 `WF` 成立）。 -/
theorem partial_inv_reachable {σ : Sys} (h : PReachable σ) : Core σ := by
  induction h with
  | init => exact init_core
  | step _ hs ih => exact pstep_core ih hs

/-- 每一步之後，每一台收到過的只會變多，宇宙也只會變大。 -/
theorem pstep_grows {σ σ' : Sys} (h : PStep σ σ') : Sub σ.U σ'.U ∧ ∀ m, Sub (σ.R m) (σ'.R m) := by
  cases h with
  | step hs => exact step_grows hs
  | writes n fields _ _ => exact ⟨sub_union_left _ _, localOp_R_grows _ _ _⟩
  | part m n P _ => exact ⟨Sub.refl _, deliverPart_R_grows _ _ _⟩
  | kept m n P _ => exact ⟨sub_union_left _ _, deliverKept_R_grows _ _ _⟩

theorem PFuture.reachable {σ σ' : Sys} (h : PReachable σ) (hf : PFuture σ σ') : PReachable σ' := by
  induction hf with
  | refl => exact h
  | step _ hs ih => exact PReachable.step ih hs

theorem PFuture.grows {σ σ' : Sys} (hf : PFuture σ σ') (m : Node) : Sub (σ.R m) (σ'.R m) := by
  induction hf with
  | refl => exact Sub.refl _
  | step _ hs ih => exact ih.trans ((pstep_grows hs).2 m)

theorem PFuture.lives_grow {σ σ' : Sys} (h : PReachable σ) (hf : PFuture σ σ') (n : Node) :
    ∀ e ∈ (σ.st n).lives, e ∈ (σ'.st n).lives := by
  have hI := partial_inv_reachable h
  have hI' := partial_inv_reachable (hf.reachable h)
  intro e he
  exact ((hI'.st n).1 e).mpr ((hf.grows n).1 e (((hI.st n).1 e).mp he))

/-! ## 定理 1–6（部分送達） -/

/-- 定理 1c（部分送達）：任三台的狀態合併滿足結合律。 -/
theorem partial_merge_assoc {σ : Sys} (h : PReachable σ) (a b c : Node) :
    merge (merge (σ.st a) (σ.st b)) (σ.st c) ≈ₛ merge (σ.st a) (merge (σ.st b) (σ.st c)) :=
  let hI := partial_inv_reachable h
  merge_assoc hI.wf (hI.st_sub a) (hI.st_sub b) (hI.st_sub c)

/-- 定理 1b（部分送達）：任何一台的狀態都已正規化，收到自己兩次不變。 -/
theorem partial_merge_idem {σ : Sys} (h : PReachable σ) (n : Node) :
    merge (σ.st n) (σ.st n) ≈ₛ σ.st n :=
  (partial_inv_reachable h).merge_idem_st n

/-- 定理 2（部分送達）：任何一步（含只收到一部分）之後，舊的自己被新的自己吸收。 -/
theorem partial_step_inflates {σ σ' : Sys} (h : PReachable σ) (hs : PStep σ σ') (m : Node) :
    merge (σ.st m) (σ'.st m) ≈ₛ σ'.st m :=
  (partial_inv_reachable h).inflates (partial_inv_reachable (PReachable.step h hs))
    (pstep_grows hs).1 m ((pstep_grows hs).2 m)

/-- 定理 3（部分送達）：任何操作與送達（亂序、只送一部分、重送、一個號碼的幾格分開送），
兩台收到過的元素相同，狀態就相同。 -/
theorem partial_convergence {σ : Sys} (h : PReachable σ) (m n : Node) (hR : σ.R m ≈ₛ σ.R n) :
    σ.st m ≈ₛ σ.st n :=
  (partial_inv_reachable h).convergence m n hR

/-- 定理 5a（部分送達）：這一台已經知道「刪的人看過 c 這一格（號碼＋欄位）」，之後任何一步，
c 都不在它的頭、救回、待顯示裡。 -/
theorem partial_seen_stays_gone {σ σ' : Sys} (h : PReachable σ) (hf : PFuture σ σ') (n : Node)
    (c : Cell) (hs : inSeen (σ.st n) c.gen (c.dot, c.unit)) :
    (∀ u, c ∉ heads (σ'.st n) u) ∧ c ∉ rescue (σ'.st n) ∧ c ∉ pending (σ'.st n) :=
  seen_is_gone _ c (inSeen_mono (hf.lives_grow h n) hs)

/-- 定理 5b（部分送達）：這一台收到過的一格 c（任何一部分、任何先後），那一代在這一台已死、刪的人沒看過
**這一格**、這一格沒被按掉：c 在救回清單裡，或被一個在救回清單裡、看過它的格蓋住。
不需要「收齊」：只收到一筆交易的一格也成立。舊寫法（`seen` 只記號碼）在這裡不成立：
`Counterexample.lean` 的 `dot_seen_loses_unseen`。 -/
theorem partial_received_unseen_is_rescued {σ : Sys} (h : PReachable σ) (n : Node) (c : Cell)
    (hc : c ∈ (σ.R n).cells) (hdead : dead (σ.st n) c.gen ∨ dead2 (σ.st n) c.genOther)
    (hns : ¬ inSeen (σ.st n) c.gen (c.dot, c.unit))
    (hns2 : ¬ inSeen2 (σ.st n) c.genOther (c.dot, c.unit))
    (hnd : ¬ dismissed (σ.st n) (c.dot, c.unit)) :
    (∃ c' ∈ rescue (σ.st n), c'.bare = c.bare) ∨
      ∃ h ∈ rescue (σ.st n), h.unit = c.unit ∧ h.gen = c.gen ∧ h.genOther = c.genOther ∧ c.dot ∈ h.saw :=
  (partial_inv_reachable h).received_unseen_is_rescued n c hc hdead hns hns2 hnd

/-- 定理 6（部分送達）：第 g 代死了、這一台現在又看到它存在，就有一次代數大於 2g 的建立，
而且**建立它的那一台**握有代數 ≥ 2g 的紀錄（它是在已經知道第 g 代被刪之後重建的）。
整份送達版（`no_resurrection`）說的是「這一台也握有」；部分送達下這一台可能先收到重建、後收到刪除，
所以改成建立它的那一台。 -/
theorem partial_no_resurrection {σ : Sys} (h : PReachable σ) (n : Node) (g : Nat) (hg : 1 ≤ g)
    (hd : dead (σ.st n) g) (hx : existsNow (σ.st n)) :
    ∃ e ∈ (σ.st n).lives, e.life % 2 = 1 ∧ 2 * g < e.life ∧
      ∃ e' ∈ (σ.R e.dot.origin).lives, e'.life + 1 = e.life ∧ 2 * g ≤ e'.life := by
  have hI := partial_inv_reachable h
  obtain ⟨e, he, hodd, hlt, _⟩ := alive_after_dead _ g hd hx
  have heU : e ∈ σ.U.lives := (hI.st_sub n).1 e he
  obtain ⟨e', he', hl⟩ := hI.recreateAt e heU hodd (by omega)
  exact ⟨e, he, hodd, hlt, e', he', hl, by omega⟩

namespace ResurrectionExample

/-- a 建立、永久刪除、再建立（代數 1、2、3）；b 只收到重建那一筆，沒收到它建在其上的刪除。 -/
def σ1 : Sys := Sys.init.localOp "a" (createN (Sys.init.st "a") (Sys.init.newDot "a") [("title", "t")])
def σ2 : Sys := σ1.localOp "a" (purgeN (σ1.st "a") (σ1.newDot "a"))
def σ3 : Sys := σ2.localOp "a" (createN (σ2.st "a") (σ2.newDot "a") [("title", "u")])
def onlyRecreate : State := ⟨(σ3.R "a").lives.filter (fun e => e.life == 3), [], []⟩
def σ4 : Sys := σ3.deliverPart "b" onlyRecreate

theorem reach4 : PReachable σ4 :=
  have r1 : PReachable σ1 :=
    PReachable.step PReachable.init (PStep.step (Step.create _ _ _ (by decide) (by decide)))
  have r2 : PReachable σ2 := PReachable.step r1 (PStep.step (Step.purge _ _ (by decide)))
  have r3 : PReachable σ3 := PReachable.step r2 (PStep.step (Step.create _ _ _ (by decide) (by decide)))
  PReachable.step r3 (PStep.part _ _ "a" _ ⟨fun _ h => (List.mem_filter.mp h).1,
    fun _ h => by simp [onlyRecreate] at h, fun _ h => by simp [onlyRecreate] at h⟩)

end ResurrectionExample

open ResurrectionExample in
/-- 定理 6 的整份送達寫法（「**這一台**握有代數 ≥ 2g 的紀錄」）在部分送達下不成立，不只是證不出來：
走得到的 σ4 裡，第 1 代在 b 已死、b 看到它存在，但 b 的生命事件只有重建那一筆，沒有代數 ≥ 2 而且恰好比重建小一的紀錄。
（`partial_no_resurrection` 在同一個狀態成立：建立它的 a 握有刪除。） -/
theorem no_resurrection_here_fails :
    PReachable σ4 ∧ dead (σ4.st "b") 1 ∧ existsNow (σ4.st "b") ∧
      ¬ ∃ e ∈ (σ4.st "b").lives, e.life % 2 = 1 ∧ 2 * 1 < e.life ∧
        ∃ e' ∈ (σ4.st "b").lives, e'.life + 1 = e.life ∧ 2 * 1 ≤ e'.life := by
  refine ⟨reach4, ?_, ?_, ?_⟩ <;> decide

/-! ## 待顯示（`pending`） -/

/-- 待顯示是什麼：這一台收到過、沒被取代、不是被有值的副本蓋住、兩則筆記那一代都還沒死、而代數比這一台目前的代新
（這一列的，或第二則筆記的）的格，一定在待顯示裡（不會被丟掉）。 -/
theorem Core.received_newer_is_pending {σ : Sys} (hI : Core σ) (n : Node) (c : Cell)
    (hc : c ∈ (σ.R n).cells) (hns : ¬ superseded (σ.R n) c) (hsh : ¬ shadowed (σ.R n) c)
    (hnd : ¬ dead (σ.st n) c.gen) (hnd2 : ¬ dead2 (σ.st n) c.genOther)
    (hg : currentGen (σ.st n) < c.gen ∨ currentGen2 (σ.st n) < c.genOther) :
    c ∈ pending (σ.st n) := by
  have hl : ∀ e ∈ (σ.R n).lives, e ∈ (σ.st n).lives := fun e he => ((hI.st n).1 e).mpr he
  have hne : ¬ ended (σ.R n) c := by
    rintro (⟨hd, -⟩ | ⟨hd, -⟩)
    · exact hnd (dead_mono hl hd)
    · exact hnd2 (dead2_mono hl hd)
  have hst : c ∈ (σ.st n).cells :=
    ((hI.st n).2.1 c).mpr (mem_norm_cells.mpr ⟨hc, hns, hne, hsh⟩)
  have hnorm := hI.st_normal n hst
  exact List.mem_filter.mpr ⟨mem_norm_cells.mpr ⟨hst, hnorm.1, hnorm.2.1, hnorm.2.2⟩, by simpa using hg⟩

theorem partial_received_newer_is_pending {σ : Sys} (h : PReachable σ) (n : Node) (c : Cell)
    (hc : c ∈ (σ.R n).cells) (hns : ¬ superseded (σ.R n) c) (hsh : ¬ shadowed (σ.R n) c)
    (hnd : ¬ dead (σ.st n) c.gen) (hnd2 : ¬ dead2 (σ.st n) c.genOther)
    (hg : currentGen (σ.st n) < c.gen ∨ currentGen2 (σ.st n) < c.genOther) :
    c ∈ pending (σ.st n) :=
  (partial_inv_reachable h).received_newer_is_pending n c hc hns hsh hnd hnd2 hg

/-! ## 收齊才算（`parts`）

提案第 2.8、2.11 節：一個號碼（一筆交易）寫的幾個元素可以分開到；每個元素帶 `parts`（那個號碼一共寫了幾個元素），
收件端照**自己收到的**元素算是否收齊（`complete`），不能看「收到任一份」，也不能看全世界。
這裡證明這個只用收件端資料的判斷，恰好等於「那個號碼在任何地方寫過的每一個元素，這一台都收到了」（`complete_iff`）。
它是壓實的 `acked`／`F` 的基礎；性質 7 在部分送達下還沒證（README「下一步」）。 -/

/-- 一個元素。一格以它去掉值的樣子（`bare`）為準：同一筆寫入有值與沒有值的副本是同一個元素
（實作照（表、列、欄位）去重計數，副本只多一個「沒有值」的記號）。 -/
inductive Elem
  | life (e : LifeEvent)
  | cell (b : Cell)
  | dis (x : DismissEvent)
deriving DecidableEq

def Elem.dot : Elem → Dot
  | .life e => e.dot
  | .cell b => b.dot
  | .dis x => x.dot

/-- 元素在 `S` 裡（一格：它的某一份副本在 `S` 裡）。 -/
def Elem.In (S : State) : Elem → Prop
  | .life e => e ∈ S.lives
  | .cell b => ∃ c ∈ S.cells, c.bare = b
  | .dis x => x ∈ S.dismissals

def Elem.parts : Elem → Nat
  | .life e => e.parts
  | .cell b => b.parts
  | .dis x => x.parts

/-- `S` 裡號碼是 `d` 的元素。 -/
def elemsAt (S : State) (d : Dot) : List Elem :=
  (S.lives.filter (fun e => decide (e.dot = d))).map .life ++
  (S.cells.filter (fun c => decide (c.dot = d))).map (fun c => .cell c.bare) ++
  (S.dismissals.filter (fun x => decide (x.dot = d))).map .dis

/-- 去掉重複（收件端數「收到幾個不同的元素」；執行檔也用它把狀態去重）。 -/
def uniq {α} [DecidableEq α] : List α → List α
  | [] => []
  | a :: l => if a ∈ l then uniq l else a :: uniq l

theorem mem_uniq {α} [DecidableEq α] {l : List α} {a : α} : a ∈ uniq l ↔ a ∈ l := by
  induction l with
  | nil => simp [uniq]
  | cons b l ih =>
    simp only [uniq]
    split
    · next hb => rw [ih]; simp only [List.mem_cons]; constructor
                 · exact Or.inr
                 · rintro (rfl | h); exact hb; exact h
    · simp [ih]

theorem nodup_uniq {α} [DecidableEq α] (l : List α) : (uniq l).Nodup := by
  induction l with
  | nil => simp [uniq]
  | cons b l ih =>
    simp only [uniq]
    split
    · exact ih
    · next hb => exact List.nodup_cons.mpr ⟨fun h => hb (mem_uniq.mp h), ih⟩

/-- 收齊：收到的某一個元素說這個號碼一共 `parts` 個，而收到的不同元素至少這麼多。只讀收件端自己的資料。 -/
def complete (S : State) (d : Dot) : Prop := ∃ x ∈ elemsAt S d, x.parts ≤ (uniq (elemsAt S d)).length
instance (S : State) (d : Dot) : Decidable (complete S d) := by unfold complete; infer_instance


theorem mem_elemsAt {S : State} {d : Dot} {y : Elem} :
    y ∈ elemsAt S d ↔ y.dot = d ∧ y.In S := by
  cases y with
  | life e => simp [elemsAt, List.mem_filter, Elem.dot, Elem.In, and_comm]
  | dis x => simp [elemsAt, List.mem_filter, Elem.dot, Elem.In, and_comm]
  | cell b =>
    constructor
    · intro h
      simp only [elemsAt, List.mem_append, List.mem_map, List.mem_filter, decide_eq_true_eq] at h
      rcases h with (⟨a, _, h⟩ | ⟨a, ⟨ha, hd⟩, h⟩) | ⟨a, _, h⟩
      · cases h
      · cases h; exact ⟨hd, a, ha, rfl⟩
      · cases h
    · rintro ⟨hd, c, hc, rfl⟩
      simp only [elemsAt, List.mem_append, List.mem_map, List.mem_filter, decide_eq_true_eq]
      exact Or.inl (Or.inr ⟨c, ⟨hc, hd⟩, rfl⟩)

theorem elemsAt_mono {S T : State} (h : Sub S T) {d : Dot} {y : Elem} :
    y ∈ elemsAt S d → y ∈ elemsAt T d := by
  rw [mem_elemsAt, mem_elemsAt]
  cases y with
  | life e => exact fun ⟨h1, h2⟩ => ⟨h1, h.1 e h2⟩
  | cell b => exact fun ⟨h1, c, hc, hb⟩ => ⟨h1, c, h.2.1 c hc, hb⟩
  | dis x => exact fun ⟨h1, h2⟩ => ⟨h1, h.2.2 x h2⟩

/-- 不重複的串列放進另一個串列，長度不會變長。 -/
theorem length_le_of_nodup_subset {l₁ l₂ : List Elem} (h₁ : l₁.Nodup) (hs : ∀ a ∈ l₁, a ∈ l₂) :
    l₁.length ≤ l₂.length := by
  induction l₁ generalizing l₂ with
  | nil => simp
  | cons a t ih =>
    have ⟨hat, ht⟩ := List.nodup_cons.mp h₁
    have ha : a ∈ l₂ := hs a (List.mem_cons_self ..)
    have hsub : ∀ b ∈ t, b ∈ l₂.erase a := fun b hb =>
      (List.mem_erase_of_ne (fun e => hat (by subst e; exact hb))).mpr (hs b (List.mem_cons_of_mem _ hb))
    have := ih ht hsub
    rw [List.length_erase_of_mem ha] at this
    have : 0 < l₂.length := List.length_pos_of_mem ha
    simp only [List.length_cons]; omega

/-- 不重複的 `A` 放在 `L` 裡，而且 `L` 不比 `A` 長：`L` 的每一個都在 `A` 裡。 -/
theorem subset_of_length_le {A L : List Elem} (hA : A.Nodup) (hs : ∀ a ∈ A, a ∈ L)
    (hlen : L.length ≤ A.length) : ∀ y ∈ L, y ∈ A := by
  intro y hy
  by_cases hyA : y ∈ A
  · exact hyA
  exfalso
  have hsub : ∀ a ∈ A, a ∈ L.erase y := fun a ha =>
    (List.mem_erase_of_ne (fun e => hyA (by subst e; exact ha))).mpr (hs a ha)
  have := length_le_of_nodup_subset hA hsub
  rw [List.length_erase_of_mem hy] at this
  have : 0 < L.length := List.length_pos_of_mem hy
  omega

/-- 每一個號碼的元素：宇宙裡號碼是 `d` 的不同元素可以排成一個不重複的串列 `L`，每一個元素的 `parts` 都是 `L` 的長度。 -/
def PartsInv (U : State) : Prop :=
  ∀ d, ∃ L : List Elem, L.Nodup ∧ (∀ y, y ∈ elemsAt U d ↔ y ∈ L) ∧ ∀ y ∈ L, y.parts = L.length

/-- 一次本機操作加入的元素：不重複地列出來，每一個的 `parts` 都是個數。 -/
def PartsOK (N : State) : Prop :=
  ∃ L : List Elem, L.Nodup ∧ (∀ y, y.In N ↔ y ∈ L) ∧ ∀ y ∈ L, y.parts = L.length

theorem nodup_map_fst {α β γ} {l : List (α × β)} (h : (l.map Prod.fst).Nodup) (F : α × β → γ)
    (hF : ∀ a b, F a = F b → a.1 = b.1) : (l.map F).Nodup := by
  induction l with
  | nil => simp
  | cons a l ih =>
    simp only [List.map_cons, List.nodup_cons, List.mem_map] at h ⊢
    refine ⟨?_, ih h.2⟩
    rintro ⟨b, hb, hab⟩
    exact h.1 ⟨b, hb, hF _ _ hab⟩

/-- 只有格子的一次操作（寫入、改名、清空、建立的欄位以外）：每一格各一個元素，欄位不重複所以不重複。 -/
theorem cellsOnly_parts {N : State} (hl : N.lives = []) (hd : N.dismissals = [])
    (hu : (N.cells.map Cell.unit).Nodup) (hp : ∀ c ∈ N.cells, c.parts = N.cells.length) : PartsOK N := by
  refine ⟨N.cells.map (fun c => .cell c.bare), ?_, fun y => ?_, fun y hy => ?_⟩
  · have : ∀ l : List Cell, (l.map Cell.unit).Nodup → (l.map (fun c => Elem.cell c.bare)).Nodup := by
      intro l hl'
      induction l with
      | nil => simp
      | cons a l ih =>
        simp only [List.map_cons, List.nodup_cons, List.mem_map] at hl' ⊢
        refine ⟨?_, ih hl'.2⟩
        rintro ⟨b, hb, hab⟩
        simp only [Elem.cell.injEq] at hab
        have hu := congrArg Cell.unit hab
        exact hl'.1 ⟨b, hb, hu⟩
    exact this _ hu
  · cases y with
    | life e => simp [Elem.In, hl]
    | dis x => simp [Elem.In, hd]
    | cell b => simp [Elem.In, List.mem_map]
  · simp only [List.mem_map] at hy
    obtain ⟨c, hc, rfl⟩ := hy
    simp only [Elem.parts, List.length_map]; exact hp c hc

theorem createN_parts (S : State) (d : Dot) (fields : List (UnitName × Val))
    (hnd : (fields.map Prod.fst).Nodup) : PartsOK (createN S d fields) := by
  let F : UnitName × Val → Elem := fun f => .cell (Cell.bare
    { dot := d, unit := f.1, gen := genOf (life S + 1), genOther := 0, saw := [], val := f.2
      deleted := false, valueless := false, parts := fields.length + 1 })
  refine ⟨.life ⟨d, life S + 1, 0, [], fields.length + 1⟩ :: fields.map F, ?_, ?_, ?_⟩
  · refine List.nodup_cons.mpr ⟨?_, nodup_map_fst hnd F (fun a b h => by
      simp only [F, Elem.cell.injEq] at h; exact congrArg Cell.unit h)⟩
    simp [F]
  · intro y
    cases y with
    | life e => simp [Elem.In, createN, F, eq_comm]
    | dis x => simp [Elem.In, createN, F]
    | cell b =>
      simp only [Elem.In, createN, List.mem_map, List.mem_cons, reduceCtorEq, false_or, F,
        Elem.cell.injEq]
      constructor
      · rintro ⟨c, ⟨f, hf, rfl⟩, rfl⟩; exact ⟨f, hf, rfl⟩
      · rintro ⟨f, hf, rfl⟩; exact ⟨_, ⟨f, hf, rfl⟩, rfl⟩
  · intro y hy
    simp only [List.mem_cons, List.mem_map] at hy
    rcases hy with rfl | ⟨f, _, rfl⟩ <;> simp [Elem.parts, F, Cell.bare]

theorem cellsN_parts (S : State) (d : Dot) (two : Bool) (fs : List (UnitName × Payload))
    (hnd : (fs.map Prod.fst).Nodup) : PartsOK (cellsN S d two fs.length fs) := by
  apply cellsOnly_parts rfl rfl
  · simp only [cellsN, List.map_map]
    have : (Cell.unit ∘ cellOf S d two fs.length) = Prod.fst := by funext f; rfl
    rw [this]; exact hnd
  · intro c hc
    simp only [cellsN, List.mem_map] at hc
    obtain ⟨f, _, rfl⟩ := hc
    simp [cellsN, cellOf]

theorem writeN_parts (S : State) (d : Dot) (u : UnitName) (p : Payload) (two : Bool) :
    PartsOK (writeN S d u p two) := by
  rw [writeN_eq]; exact cellsN_parts S d two [(u, p)] (by simp)

theorem writesN_parts (S : State) (d : Dot) (fs : List (UnitName × Payload))
    (hnd : (fs.map Prod.fst).Nodup) : PartsOK (writesN S d fs) := by
  rw [writesN_eq]; exact cellsN_parts S d false fs hnd

theorem single_parts {N : State} {y : Elem} (hy : y.parts = 1)
    (hmem : ∀ z, z.In N ↔ z = y) :
    PartsOK N :=
  ⟨[y], by simp, fun z => by rw [hmem z]; simp, fun z hz => by simp at hz; subst hz; simpa using hy⟩

theorem lifeOnly_parts {e : LifeEvent} (hp : e.parts = 1) : PartsOK ⟨[e], [], []⟩ :=
  single_parts (y := .life e) hp (fun z => by cases z <;> simp [Elem.In])

theorem purgeN_parts (S : State) (d : Dot) : PartsOK (purgeN S d) := lifeOnly_parts rfl
theorem create2N_parts (S : State) (d : Dot) : PartsOK (create2N S d) := lifeOnly_parts rfl
theorem purge2N_parts (S : State) (d : Dot) : PartsOK (purge2N S d) := lifeOnly_parts rfl

theorem dismissN_parts (d : Dot) (D : List Cell) : PartsOK (dismissN d D) :=
  single_parts (y := .dis ⟨d, dismissItems D, 1⟩) rfl
    (fun z => by cases z <;> simp [Elem.In, dismissN, eq_comm])

theorem init_parts : PartsInv Sys.init.U :=
  fun _ => ⟨[], by simp, fun y => by cases y <;> simp [elemsAt, Sys.init, State.empty], by simp⟩

theorem localOp_parts {σ : Sys} {n : Node} {N : State} (hI : Core σ) (hP : PartsInv σ.U)
    (hN : AllDot N (σ.newDot n)) (hok : PartsOK N) : PartsInv (σ.localOp n N).U := by
  intro d
  have hfresh := hI.newDot_fresh n
  -- 宇宙裡沒有新號碼的元素
  have oldNot : ∀ y ∈ elemsAt σ.U d, y.dot ≠ σ.newDot n := by
    intro y hy he
    rw [mem_elemsAt] at hy
    apply hfresh
    rw [← he]
    cases y with
    | life e => exact Or.inl ⟨e, hy.2, Or.inl rfl⟩
    | cell b => obtain ⟨c, hc, rfl⟩ := hy.2; have := dots_cell hc; exact this
    | dis x => exact Or.inr (Or.inr ⟨x, hy.2, Or.inl rfl⟩)
  have newIs : ∀ y : Elem, y.In N → y.dot = σ.newDot n := by
    intro y hy
    cases y with
    | life e => exact hN.1 e hy
    | cell b => obtain ⟨c, hc, rfl⟩ := hy; exact hN.2.1 c hc
    | dis x => exact hN.2.2 x hy
  have split : ∀ y : Elem, y ∈ elemsAt (σ.localOp n N).U d ↔
      y ∈ elemsAt σ.U d ∨ (y.dot = d ∧ y.In N) := by
    intro y
    simp only [mem_elemsAt, Sys.localOp]
    cases y with
    | life e => simp [Elem.In, union_lives, List.mem_append, and_or_left]
    | dis x => simp [Elem.In, union_dismissals, List.mem_append, and_or_left]
    | cell b =>
      simp only [Elem.In, union_cells, List.mem_append]
      constructor
      · rintro ⟨h1, c, hc | hc, hb⟩
        · exact Or.inl ⟨h1, c, hc, hb⟩
        · exact Or.inr ⟨h1, c, hc, hb⟩
      · rintro (⟨h1, c, hc, hb⟩ | ⟨h1, c, hc, hb⟩)
        · exact ⟨h1, c, Or.inl hc, hb⟩
        · exact ⟨h1, c, Or.inr hc, hb⟩
  by_cases hd : d = σ.newDot n
  · subst hd
    obtain ⟨L, hL, hmem, hparts⟩ := hok
    refine ⟨L, hL, fun y => ?_, hparts⟩
    rw [split]
    constructor
    · rintro (h | ⟨_, h⟩)
      · exact absurd (mem_elemsAt.mp h).1 (oldNot y h)
      · exact (hmem y).mp h
    · intro h; exact Or.inr ⟨newIs y ((hmem y).mpr h), (hmem y).mpr h⟩
  · obtain ⟨L, hL, hmem, hparts⟩ := hP d
    refine ⟨L, hL, fun y => ?_, hparts⟩
    rw [split, ← hmem]
    constructor
    · rintro (h | ⟨h1, h2⟩)
      · exact h
      · exact absurd (h1.symm.trans (newIs y h2)) hd
    · exact Or.inl

/-- 收到沒有值的副本，宇宙裡的元素不變（副本和原本是同一個元素）。 -/
theorem kept_parts {U : State} (hP : PartsInv U) (P : State) (hPU : Sub P U) :
    PartsInv (union U (bareOf P)) := by
  intro d
  obtain ⟨L, hL, hmem, hparts⟩ := hP d
  refine ⟨L, hL, fun y => ?_, hparts⟩
  rw [← hmem, mem_elemsAt, mem_elemsAt]
  cases y with
  | life e => simp [Elem.In, union_lives, bareOf]
  | dis x => simp [Elem.In, union_dismissals, bareOf]
  | cell b =>
    simp only [Elem.In, union_cells, List.mem_append]
    constructor
    · rintro ⟨h1, c, hc | hc, hb⟩
      · exact ⟨h1, c, hc, hb⟩
      · simp only [bareOf, List.mem_map] at hc
        obtain ⟨c0, hc0, rfl⟩ := hc
        exact ⟨h1, c0, hPU.2.1 c0 hc0, by rw [← hb, keptCopy_bare]⟩
    · rintro ⟨h1, c, hc, hb⟩; exact ⟨h1, c, Or.inl hc, hb⟩

theorem pstep_parts {σ σ' : Sys} (hI : Core σ) (hP : PartsInv σ.U) (h : PStep σ σ') :
    PartsInv σ'.U := by
  cases h with
  | step hs =>
    cases hs with
    | create n fields _ hnd =>
      exact localOp_parts hI hP (createN_allDot _ _ _) (createN_parts _ _ _ hnd)
    | write n u p two _ _ =>
      exact localOp_parts hI hP (writeN_allDot _ _ _ _ _) (writeN_parts _ _ _ _ _)
    | purge n _ => exact localOp_parts hI hP (purgeN_allDot _ _) (purgeN_parts _ _)
    | create2 n _ => exact localOp_parts hI hP (create2N_allDot _ _) (create2N_parts _ _)
    | purge2 n _ => exact localOp_parts hI hP (purge2N_allDot _ _) (purge2N_parts _ _)
    | dismiss n D _ => exact localOp_parts hI hP (dismissN_allDot _ _) (dismissN_parts _ _)
    | deliver m n => exact hP
  | writes n fields _ hnd =>
    exact localOp_parts hI hP (writesN_allDot _ _ _) (writesN_parts _ _ _ hnd)
  | part m n P _ => exact hP
  | kept m n P hP' => exact kept_parts hP P (hP'.trans (hI.sub n))

theorem partsInv_reachable {σ : Sys} (h : PReachable σ) : PartsInv σ.U := by
  induction h with
  | init => exact init_parts
  | step hr hs ih => exact pstep_parts (partial_inv_reachable hr) ih hs

/-- 收齊才算：第 n 台只用自己收到的元素與它們帶的 `parts` 判斷「號碼 d 收齊了」，
恰好等於「收到過 d 的至少一個元素，而且 d 在任何地方寫過的每一個元素都收到了」。
只送一部分時，收到一個號碼的一格**不**算收齊（`PendingExample` 的 `complete_example`）。 -/
theorem complete_iff {σ : Sys} (h : PReachable σ) (n : Node) (d : Dot) :
    complete (σ.R n) d ↔
      (∃ y, y ∈ elemsAt (σ.R n) d) ∧ ∀ y ∈ elemsAt σ.U d, y ∈ elemsAt (σ.R n) d := by
  have hI := partial_inv_reachable h
  obtain ⟨L, hL, hmem, hparts⟩ := partsInv_reachable h d
  have hRU : ∀ y ∈ elemsAt (σ.R n) d, y ∈ L := fun y hy => (hmem y).mp (elemsAt_mono (hI.sub n) hy)
  have hAL : ∀ a ∈ uniq (elemsAt (σ.R n) d), a ∈ L := fun a ha => hRU a (mem_uniq.mp ha)
  constructor
  · rintro ⟨x, hx, hle⟩
    refine ⟨⟨x, hx⟩, fun y hy => ?_⟩
    rw [hparts x (hRU x hx)] at hle
    exact mem_uniq.mp (subset_of_length_le (nodup_uniq _) hAL hle y ((hmem y).mp hy))
  · rintro ⟨⟨x, hx⟩, hall⟩
    refine ⟨x, hx, ?_⟩
    rw [hparts x (hRU x hx)]
    exact length_le_of_nodup_subset hL (fun y hy => mem_uniq.mpr (hall y ((hmem y).mpr hy)))

namespace PendingExample

/-- a 建立（一個欄位）；b 只收到建立的那一格、還沒收到建立本身；之後再收到建立本身。 -/
def σ1 : Sys := Sys.init.localOp "a" (createN (Sys.init.st "a") (Sys.init.newDot "a") [("title", "t")])
def onlyCells : State := ⟨[], (σ1.R "a").cells, []⟩
def onlyLife : State := ⟨(σ1.R "a").lives, [], []⟩
def σ2 : Sys := σ1.deliverPart "b" onlyCells
def σ3 : Sys := σ2.deliverPart "b" onlyLife
def theCell : Cell := ⟨⟨"a", 1⟩, "title", 1, 0, [], "t", false, false, 2⟩

theorem reach1 : PReachable σ1 :=
  PReachable.step PReachable.init (PStep.step (Step.create _ _ _ (by decide) (by decide)))
theorem reach2 : PReachable σ2 :=
  PReachable.step reach1 (PStep.part _ _ "a" _ ⟨fun _ h => by simp [onlyCells] at h,
    fun _ h => h, fun _ h => by simp [onlyCells] at h⟩)
theorem reach3 : PReachable σ3 :=
  PReachable.step reach2 (PStep.part _ _ "a" _ ⟨fun _ h => by
    simp only [onlyLife] at h
    exact (deliverPart_R_grows σ1 "b" onlyCells "a").1 _ h,
    fun _ h => by simp [onlyLife] at h, fun _ h => by simp [onlyLife] at h⟩)

end PendingExample

open PendingExample in
/-- 部分送達下 `pending` 走得到：b 先收到 a 建立時寫的那一格、還沒收到建立本身，那一格在 b 的待顯示裡、
不是頭；收到建立本身之後，它變成頭、待顯示清空。整份送達下建立和它的格一起到，待顯示永遠是空的。 -/
theorem pending_reachable :
    PReachable σ2 ∧ theCell ∈ pending (σ2.st "b") ∧ theCell ∉ heads (σ2.st "b") "title" ∧
      PReachable σ3 ∧ theCell ∈ heads (σ3.st "b") "title" ∧ pending (σ3.st "b") = [] := by
  refine ⟨reach2, ?_, ?_, reach3, ?_, ?_⟩ <;> decide

open PendingExample in
/-- 同一個情境的「收齊」：a:1 寫了兩個元素（建立本身與標題那一格，`parts = 2`）。b 只收到那一格時不算收齊，
兩個都收到才算；a 自己一直算收齊。 -/
theorem complete_example :
    ¬ complete (σ2.R "b") ⟨"a", 1⟩ ∧ complete (σ3.R "b") ⟨"a", 1⟩ ∧ complete (σ2.R "a") ⟨"a", 1⟩ := by
  decide

/-! ## 差分測試的執行檔用的（`Main.lean`）

執行檔的每一步就是上面 `PStep` 的一步（`Sys.localOp`、`Sys.deliver`、`Sys.deliverPart`，挑的元素是來源收到過的子集合：
`pickItems_sub`），之後把那一台的狀態與收到過的去重（`dedup_same`：元素相同；檢視只看元素）。
不去重時兩台反覆互送，串列每次加倍。 -/

/-- 三個部分各自去掉重複。 -/
def dedup (S : State) : State := ⟨uniq S.lives, uniq S.cells, uniq S.dismissals⟩

theorem dedup_same (S : State) : dedup S ≈ₛ S :=
  ⟨fun _ => mem_uniq, fun _ => mem_uniq, fun _ => mem_uniq⟩

/-- 只送一部分時挑的元素（差分測試的輸入格式，`Main.lean` 檔頭）：`(號碼, 欄位)` 送那一格；`(號碼, "*")` 送那個號碼的
生命事件，連同同一個號碼的格（實作把建立的欄位值放在同一個標記裡一起送）；`(號碼, "*dismissed")` 送那個號碼的按掉。 -/
def pickItems (items : List (Dot × String)) (S : State) : State :=
  ⟨S.lives.filter (fun e => items.contains (e.dot, "*")),
   S.cells.filter (fun c => items.contains (c.dot, c.unit) || items.contains (c.dot, "*")),
   S.dismissals.filter (fun e => items.contains (e.dot, "*dismissed"))⟩

theorem pickItems_sub (items : List (Dot × String)) (S : State) : Sub (pickItems items S) S :=
  ⟨fun _ h => (List.mem_filter.mp h).1, fun _ h => (List.mem_filter.mp h).1,
   fun _ h => (List.mem_filter.mp h).1⟩

/-- 執行檔的「只送一部分」：一步 `PStep.part`。 -/
theorem pick_is_part (σ : Sys) (dst src : Node) (items : List (Dot × String)) :
    PStep σ (σ.deliverPart dst (pickItems items (σ.R src))) :=
  PStep.part σ dst src _ (pickItems_sub items _)

/-- 執行檔的「送沒有值的副本」：一步 `PStep.kept`。 -/
theorem kept_is_step (σ : Sys) (dst src : Node) (items : List (Dot × String)) :
    PStep σ (σ.deliverKept dst (pickItems items (σ.R src))) :=
  PStep.kept σ dst src _ (pickItems_sub items _)

end Onden
