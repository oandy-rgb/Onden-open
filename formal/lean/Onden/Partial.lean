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

inductive PStep : Sys → Sys → Prop
  /-- 整份送達系統的每一步（本機操作與整份送達）。 -/
  | step {σ σ' : Sys} : Step σ σ' → PStep σ σ'
  /-- 一筆交易寫好幾個欄位。 -/
  | writes (σ : Sys) (n : Node) (fields : List (UnitName × Val)) :
      alive (life (σ.st n)) → (fields.map Prod.fst).Nodup →
      PStep σ (σ.localOp n (writesN (σ.st n) (σ.newDot n) fields))
  /-- 第 m 台收到第 n 台收到過的任意一部分。 -/
  | part (σ : Sys) (m n : Node) (P : State) : Sub P (σ.R n) → PStep σ (σ.deliverPart m P)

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

theorem writes_core {σ : Sys} (hI : Core σ) (n : Node) (fields : List (UnitName × Val))
    (hnd : (fields.map Prod.fst).Nodup) :
    LocalCore σ n (writesN (σ.st n) (σ.newDot n) fields) := by
  let g := genOf (life (σ.st n))
  have hy : ∀ c ∈ (writesN (σ.st n) (σ.newDot n) fields).cells,
      c.dot = σ.newDot n ∧ c.gen = g ∧ c.saw = sawFor (σ.st n) c.unit g := by
    intro c hc; simp only [writesN, List.mem_map] at hc; obtain ⟨f, _, rfl⟩ := hc
    exact ⟨rfl, rfl, rfl⟩
  have hfresh := hI.newDot_fresh n
  have sawOld : ∀ u, ∀ d ∈ sawFor (σ.st n) u g, dotsOf σ.U d := by
    intro u d hd
    obtain ⟨h, hh, _, hd⟩ := mem_sawFor.mp hd
    rcases hd with rfl | hd
    · exact dots_cell (hI.st_U hh)
    · exact dots_saw (hI.st_U hh) hd
  have hlives : (writesN (σ.st n) (σ.newDot n) fields).lives = [] := rfl
  have hdis : (writesN (σ.st n) (σ.newDot n) fields).dismissals = [] := rfl
  refine ⟨?_, ?_, writesN_allDot _ _ _, ?_, ?_, by simp [hlives]⟩
  · apply wf_union_of hI.wf
    · intro x hx y hy' hu hg hd hn
      rcases hn with hn | hn
      · -- x 是新的一格：有人看過它，不可能（號碼是新的）
        rw [(hy x hn).1] at hd
        rcases List.mem_append.mp hy' with hy' | hy'
        · exact absurd (dots_saw hy' hd) hfresh
        · rw [(hy y hy').2.2] at hd; exact absurd (sawOld _ _ hd) hfresh
      · obtain ⟨_, hyg, hys⟩ := hy y hn
        rw [hys] at hd ⊢
        rcases List.mem_append.mp hx with hx | hx
        · obtain ⟨h, hh, ⟨hhu, hhg⟩, hd'⟩ := mem_sawFor.mp hd
          intro d hdx
          apply mem_sawFor.mpr
          rcases hd' with hd' | hd'
          · have : x = h := hI.unique x hx h (hI.st_U hh) hd' (hu.trans hhu.symm)
            subst this; exact ⟨x, hh, ⟨hhu, hhg⟩, Or.inr hdx⟩
          · exact ⟨h, hh, ⟨hhu, hhg⟩, Or.inr (hI.wf.sawTrans x hx h (hI.st_U hh)
              (hu.trans hhu.symm) (hg.trans (hyg.trans hhg.symm)) hd' d hdx)⟩
        · rw [(hy x hx).1] at hd; exact absurd (sawOld _ _ hd) hfresh
    · intro x hx hd
      rw [(hy x hx).1, (hy x hx).2.2] at hd; exact hfresh (sawOld _ _ hd)
    · intro e he x _ _ hs hn
      rcases hn with hn | hn
      · simp [hlives] at hn
      · rcases List.mem_append.mp he with he | he
        · have h1 : dotsOf σ.U x.dot := dots_seen he hs
          rw [(hy x hn).1] at h1; exact (hfresh h1).elim
        · simp [hlives] at he
    · intro e he x _ hi hn
      rcases hn with hn | hn
      · simp [hdis] at hn
      · rcases List.mem_append.mp he with he | he
        · have h1 : dotsOf σ.U x.dot := dots_item he hi
          rw [(hy x hn).1] at h1; exact (hfresh h1).elim
        · simp [hdis] at he
  · intro d hd
    rcases hd with ⟨e, he, _⟩ | ⟨c, hc, hd⟩ | ⟨x, hx, _⟩
    · simp [hlives] at he
    · rcases hd with hd | hd
      · exact Or.inl (hd.symm.trans (hy c hc).1)
      · rw [(hy c hc).2.2] at hd; exact Or.inr (sawOld _ _ hd)
    · simp [hdis] at hx
  · intro c hc d hd
    obtain ⟨_, hcg, hcs⟩ := hy c hc
    rw [hcs] at hd
    obtain ⟨h, hh, ⟨hhu, hhg⟩, hd⟩ := mem_sawFor.mp hd
    rcases hd with rfl | hd
    · exact ⟨h, hI.st_U hh, rfl, hhu, hhg.trans hcg.symm⟩
    · obtain ⟨z, hz, h1, h2, h3⟩ := hI.sawHeld h (hI.st_U hh) d hd
      exact ⟨z, hz, h1, h2.trans hhu, h3.trans (hhg.trans hcg.symm)⟩
  · intro x hx y hy' hu
    simp only [writesN, List.mem_map] at hx hy'
    obtain ⟨f, hf, rfl⟩ := hx
    obtain ⟨f', hf', rfl⟩ := hy'
    rw [nodup_fst hnd hf hf' hu]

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

theorem step_core {σ σ' : Sys} (hI : Core σ) (h : Step σ σ') : Core σ' := by
  cases h with
  | create n fields _ hnd => exact localOp_core hI (create_core hI n fields hnd)
  | write n u v _ => exact localOp_core hI (write_core hI n u v)
  | purge n hal => exact localOp_core hI (purge_core hI n hal)
  | dismiss n D hD => exact localOp_core hI (dismiss_core hI n D hD)
  | deliver m n => exact deliver_core hI m n

theorem pstep_core {σ σ' : Sys} (hI : Core σ) (h : PStep σ σ') : Core σ' := by
  cases h with
  | step hs => exact step_core hI hs
  | writes n fields _ hnd => exact localOp_core hI (writes_core hI n fields hnd)
  | part m n P hP => exact deliverPart_core hI m P (hP.trans (hI.sub n))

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
    (hc : c ∈ (σ.R n).cells) (hdead : dead (σ.st n) c.gen)
    (hns : ¬ inSeen (σ.st n) c.gen (c.dot, c.unit)) (hnd : ¬ dismissed (σ.st n) (c.dot, c.unit)) :
    c ∈ rescue (σ.st n) ∨
      ∃ h ∈ rescue (σ.st n), h.unit = c.unit ∧ h.gen = c.gen ∧ c.dot ∈ h.saw :=
  (partial_inv_reachable h).received_unseen_is_rescued n c hc hdead hns hnd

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

/-- 待顯示是什麼：這一台收到過、沒被取代、代數比這一台目前的代新的格，一定在待顯示裡（不會被丟掉）。 -/
theorem Core.received_newer_is_pending {σ : Sys} (hI : Core σ) (n : Node) (c : Cell)
    (hc : c ∈ (σ.R n).cells) (hns : ¬ superseded (σ.R n) c) (hg : currentGen (σ.st n) < c.gen) :
    c ∈ pending (σ.st n) := by
  have hnd : ¬ dead (σ.R n) c.gen := by
    unfold currentGen genOf at hg; unfold dead; rw [← hI.life_st]; omega
  have hst : c ∈ (σ.st n).cells :=
    ((hI.st n).2.1 c).mpr (mem_norm_cells.mpr ⟨hc, hns, fun he => hnd he.1⟩)
  have hnorm := hI.st_normal n hst
  exact List.mem_filter.mpr ⟨mem_norm_cells.mpr ⟨hst, hnorm.1, hnorm.2⟩, by simpa using hg⟩

theorem partial_received_newer_is_pending {σ : Sys} (h : PReachable σ) (n : Node) (c : Cell)
    (hc : c ∈ (σ.R n).cells) (hns : ¬ superseded (σ.R n) c) (hg : currentGen (σ.st n) < c.gen) :
    c ∈ pending (σ.st n) :=
  (partial_inv_reachable h).received_newer_is_pending n c hc hns hg

/-! ## 收齊才算（`parts`）

提案第 2.8、2.11 節：一個號碼（一筆交易）寫的幾個元素可以分開到；每個元素帶 `parts`（那個號碼一共寫了幾個元素），
收件端照**自己收到的**元素算是否收齊（`complete`），不能看「收到任一份」，也不能看全世界。
這裡證明這個只用收件端資料的判斷，恰好等於「那個號碼在任何地方寫過的每一個元素，這一台都收到了」（`complete_iff`）。
它是壓實的 `acked`／`F` 的基礎；性質 7 在部分送達下還沒證（README「下一步」）。 -/

/-- 一個元素。 -/
inductive Elem
  | life (e : LifeEvent)
  | cell (c : Cell)
  | dis (x : DismissEvent)
deriving DecidableEq

def Elem.dot : Elem → Dot
  | .life e => e.dot
  | .cell c => c.dot
  | .dis x => x.dot

/-- 元素在 `S` 裡。 -/
def Elem.In (S : State) : Elem → Prop
  | .life e => e ∈ S.lives
  | .cell c => c ∈ S.cells
  | .dis x => x ∈ S.dismissals

def Elem.parts : Elem → Nat
  | .life e => e.parts
  | .cell c => c.parts
  | .dis x => x.parts

/-- `S` 裡號碼是 `d` 的元素。 -/
def elemsAt (S : State) (d : Dot) : List Elem :=
  (S.lives.filter (fun e => decide (e.dot = d))).map .life ++
  (S.cells.filter (fun c => decide (c.dot = d))).map .cell ++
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
  cases y <;> simp [elemsAt, List.mem_filter, Elem.dot, Elem.In, and_comm]

theorem elemsAt_mono {S T : State} (h : Sub S T) {d : Dot} {y : Elem} :
    y ∈ elemsAt S d → y ∈ elemsAt T d := by
  rw [mem_elemsAt, mem_elemsAt]
  cases y with
  | life e => exact fun ⟨h1, h2⟩ => ⟨h1, h.1 e h2⟩
  | cell c => exact fun ⟨h1, h2⟩ => ⟨h1, h.2.1 c h2⟩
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

/-- 不重複的 `A` 放在不重複的 `L` 裡，而且一樣長：`L` 的每一個都在 `A` 裡。 -/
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
  ∃ L : List Elem, L.Nodup ∧ (∀ y, y.In N ↔ y ∈ L) ∧
    ∀ y ∈ L, y.parts = L.length

theorem nodup_map_fst {α β γ} {l : List (α × β)} (h : (l.map Prod.fst).Nodup) (F : α × β → γ)
    (hF : ∀ a b, F a = F b → a.1 = b.1) : (l.map F).Nodup := by
  induction l with
  | nil => simp
  | cons a l ih =>
    simp only [List.map_cons, List.nodup_cons, List.mem_map] at h ⊢
    refine ⟨?_, ih h.2⟩
    rintro ⟨b, hb, hab⟩
    exact h.1 ⟨b, hb, hF _ _ hab⟩

theorem createN_parts (S : State) (d : Dot) (fields : List (UnitName × Val))
    (hnd : (fields.map Prod.fst).Nodup) : PartsOK (createN S d fields) := by
  let F : UnitName × Val → Elem := fun f => .cell ⟨d, f.1, genOf (life S + 1), [], f.2, fields.length + 1⟩
  refine ⟨.life ⟨d, life S + 1, [], fields.length + 1⟩ :: fields.map F, ?_, ?_, ?_⟩
  · refine List.nodup_cons.mpr ⟨?_, nodup_map_fst hnd F (fun a b h => by
      simp only [F, Elem.cell.injEq, Cell.mk.injEq] at h; exact h.2.1)⟩
    simp [F]
  · intro y
    cases y <;> simp [Elem.In, createN, F, eq_comm]
  · intro y hy
    simp only [List.mem_cons, List.mem_map] at hy
    rcases hy with rfl | ⟨f, _, rfl⟩ <;> simp [Elem.parts, F]

theorem writesN_parts (S : State) (d : Dot) (fields : List (UnitName × Val))
    (hnd : (fields.map Prod.fst).Nodup) : PartsOK (writesN S d fields) := by
  let F : UnitName × Val → Elem :=
    fun f => .cell ⟨d, f.1, genOf (life S), sawFor S f.1 (genOf (life S)), f.2, fields.length⟩
  refine ⟨fields.map F, nodup_map_fst hnd F (fun a b h => by
      simp only [F, Elem.cell.injEq, Cell.mk.injEq] at h; exact h.2.1), ?_, ?_⟩
  · intro y
    cases y <;> simp [Elem.In, writesN, F, eq_comm]
  · intro y hy
    simp only [List.mem_map] at hy
    obtain ⟨f, _, rfl⟩ := hy; simp [Elem.parts, F]

theorem single_parts {N : State} {y : Elem} (hy : y.parts = 1)
    (hmem : ∀ z, z.In N ↔ z = y) :
    PartsOK N :=
  ⟨[y], by simp, fun z => by rw [hmem z]; simp, fun z hz => by simp at hz; subst hz; simpa using hy⟩

theorem writeN_parts (S : State) (d : Dot) (u : UnitName) (v : Val) : PartsOK (writeN S d u v) :=
  single_parts (y := .cell ⟨d, u, genOf (life S), sawFor S u (genOf (life S)), v, 1⟩) rfl
    (fun z => by cases z <;> simp [Elem.In, writeN, eq_comm])

theorem purgeN_parts (S : State) (d : Dot) : PartsOK (purgeN S d) :=
  single_parts (y := .life ⟨d, life S + 1, purgeSeen S (genOf (life S)), 1⟩) rfl
    (fun z => by cases z <;> simp [Elem.In, purgeN, eq_comm])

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
    | cell c => exact dots_cell hy.2
    | dis x => exact Or.inr (Or.inr ⟨x, hy.2, Or.inl rfl⟩)
  have newIs : ∀ y : Elem, y.In N → y.dot = σ.newDot n := by
    intro y hy
    cases y with
    | life e => exact hN.1 e hy
    | cell c => exact hN.2.1 c hy
    | dis x => exact hN.2.2 x hy
  have split : ∀ y : Elem, y ∈ elemsAt (σ.localOp n N).U d ↔
      y ∈ elemsAt σ.U d ∨ (y.dot = d ∧ y.In N) := by
    intro y
    simp only [mem_elemsAt, Sys.localOp]
    cases y <;> simp [Elem.In, union_lives, union_cells, union_dismissals, List.mem_append, and_or_left]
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

theorem pstep_parts {σ σ' : Sys} (hI : Core σ) (hP : PartsInv σ.U) (h : PStep σ σ') :
    PartsInv σ'.U := by
  cases h with
  | step hs =>
    cases hs with
    | create n fields _ hnd =>
      exact localOp_parts hI hP (createN_allDot _ _ _) (createN_parts _ _ _ hnd)
    | write n u v _ => exact localOp_parts hI hP (writeN_allDot _ _ _ _) (writeN_parts _ _ _ _)
    | purge n _ => exact localOp_parts hI hP (purgeN_allDot _ _) (purgeN_parts _ _)
    | dismiss n D _ => exact localOp_parts hI hP (dismissN_allDot _ _) (dismissN_parts _ _)
    | deliver m n => exact hP
  | writes n fields _ hnd =>
    exact localOp_parts hI hP (writesN_allDot _ _ _) (writesN_parts _ _ _ hnd)
  | part m n P _ => exact hP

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
def theCell : Cell := ⟨⟨"a", 1⟩, "title", 1, [], "t", 2⟩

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

end Onden
