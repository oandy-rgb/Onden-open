/-
性質 7（提案第 2.12 節第 2 點）：壓實之後收件。寫在收件函式 `receive F S T = merge S (drop F S T)` 上。

第 2.11 節的模型沒有「壓到只剩代數」那個整數放在哪裡，這裡照第 2.12 節的文字補上：
壓實過的狀態是 `CState`＝一份狀態加上留下的代數 `keptLife`；兩份的 `keptLife` 合併時取最大值。
算檢視時把 `keptLife` 當成一個沒有號碼意義的建立／刪除紀錄（`withFloor`），檢視照第 2.11 節算。
-/
import Onden.System

namespace Onden

/-! ## 穩定邊界與收件 -/

/-- 每個來源一個號碼。 -/
abbrev Frontier := Node → Nat

/-- `Dot ≤ F` -/
def below (F : Frontier) (d : Dot) : Prop := d.seq ≤ F d.origin
instance (F : Frontier) (d : Dot) : Decidable (below F d) := by unfold below; infer_instance

/-- `S` 裡有這一筆寫入的某一份副本（去掉值之後相同，`bare`）。「這一台有沒有這一格」按身分認，不看有沒有值：
實作認元素是按（表、列、單位、來源、序號）（`stampedMerge/unit.ts` 的 `cellKey`），收件是純 join、同一筆寫入有值的勝，
所以一台只握有沒有值的副本時，後到的有值那份不是「這一台已經有的」，不能被當成已支配而丟掉。 -/
def HasCopy (S : State) (c : Cell) : Prop := ∃ c' ∈ S.cells, c'.bare = c.bare
instance (S : State) (c : Cell) : Decidable (HasCopy S c) := by unfold HasCopy; infer_instance

theorem HasCopy.of_mem {S : State} {c : Cell} (h : c ∈ S.cells) : HasCopy S c := ⟨c, h, rfl⟩

theorem HasCopy.mono {S T : State} (h : Sub S T) {c : Cell} : HasCopy S c → HasCopy T c :=
  fun ⟨c', hc', hb⟩ => ⟨c', h.2.1 c' hc', hb⟩

/-- 從 `T` 拿掉每一個 `Dot ≤ F`、而 `S` 裡沒有的元素。格子按 `bare` 認：`S` 裡有它的任何一份副本（含沒有值的）就不拿掉；
生命事件與按掉照原樣（它們沒有「沒有值的副本」）。 -/
def drop (F : Frontier) (S T : State) : State :=
  ⟨T.lives.filter (fun e => decide (¬ (below F e.dot ∧ e ∉ S.lives))),
   T.cells.filter (fun c => decide (¬ (below F c.dot ∧ ¬ HasCopy S c))),
   T.dismissals.filter (fun x => decide (¬ (below F x.dot ∧ x ∉ S.dismissals)))⟩

/-- 收件函式。 -/
def receive (F : Frontier) (S T : State) : State := merge S (drop F S T)

/-- `F` 對第 n 台穩定：宇宙裡每一個 `Dot ≤ F` 的元素，第 n 台都收到過。格子是「收到過它的某一份副本」（`HasCopy`）。 -/
def StableFor (σ : Sys) (F : Frontier) (n : Node) : Prop :=
  (∀ e ∈ σ.U.lives, below F e.dot → e ∈ (σ.R n).lives) ∧
  (∀ c ∈ σ.U.cells, below F c.dot → HasCopy (σ.R n) c) ∧
  (∀ x ∈ σ.U.dismissals, below F x.dot → x ∈ (σ.R n).dismissals)

/-- 整份送達下，同一個號碼寫的幾格一起送達（`Inv.together`），所以收到某一份副本就收到了宇宙裡的那一份。 -/
theorem Inv.mem_of_copy {σ : Sys} (hI : Inv σ) {n : Node} {c : Cell} (hc : c ∈ σ.U.cells)
    (h : HasCopy (σ.R n) c) : c ∈ (σ.R n).cells := by
  obtain ⟨c', hc', hb⟩ := h
  exact hI.together n c' hc' c hc (bare_keys hb).1.symm

theorem drop_sub (F : Frontier) (S T : State) : Sub (drop F S T) T :=
  ⟨fun _ h => (List.mem_filter.mp h).1, fun _ h => (List.mem_filter.mp h).1,
   fun _ h => (List.mem_filter.mp h).1⟩

/-! ## 檢視相同 -/

/-- 第 2.12 節的 `view`：`exists`、`currentGen`、`heads`、`rescue`、`pending` 都相同（集合意義）。 -/
def SameView (S T : State) : Prop :=
  (existsNow S ↔ existsNow T) ∧ currentGen S = currentGen T ∧
  (∀ u c, c ∈ heads S u ↔ c ∈ heads T u) ∧ (∀ c, c ∈ rescue S ↔ c ∈ rescue T) ∧
  (∀ c, c ∈ pending S ↔ c ∈ pending T)

/-- 狀態相同（元素相同），檢視就相同。 -/
theorem sameView_of_same {S T : State} (h : S ≈ₛ T) : SameView S T := by
  have hl := life_congr h
  have hl2 := life2_congr h
  have hn := norm_congr h
  have hdead : ∀ g, dead S g ↔ dead T g := fun g => by unfold dead; rw [hl]
  have hdead2 : ∀ g, dead2 S g ↔ dead2 T g := fun g => by unfold dead2; rw [hl2]
  refine ⟨by unfold existsNow; rw [hl], by unfold currentGen; rw [hl], fun u c => ?_, fun c => ?_,
    fun c => ?_⟩
  · simp only [heads, currentGen, currentGen2, List.mem_filter, hl, hl2, hn.2.1 c]
  · simp only [rescue, List.mem_filter, hn.2.1 c, decide_eq_true_eq, hdead, hdead2]
  · simp only [pending, currentGen, currentGen2, List.mem_filter, hl, hl2, hn.2.1 c]

/-! ## 性質 7a -/

/-- 性質 7a：沒壓實的狀態上，收件和直接合併結果相同（比提案寫的「檢視相同」更強：狀態本身相同）。
前提：`F` 對這一台穩定（`Dot ≤ F` 的每一筆它都收到過）。 -/
theorem receive_uncompacted {σ : Sys} (h : Reachable σ) (F : Frontier) (n : Node)
    (hF : StableFor σ F n) (T : State) (hT : Sub T σ.U) :
    receive F (σ.st n) T ≈ₛ merge (σ.st n) T := by
  have hI := inv_reachable h
  unfold receive merge
  have hD : Sub (drop F (σ.st n) T) σ.U := (drop_sub F _ T).trans hT
  have h1 : norm (union (σ.st n) (drop F (σ.st n) T)) ≈ₛ norm (union (σ.R n) (drop F (σ.st n) T)) :=
    (norm_congr (union_congr (hI.st n) (Same.refl _))).trans (absorb_left hI.wf (hI.sub n))
  have h2 : norm (union (σ.st n) T) ≈ₛ norm (union (σ.R n) T) :=
    (norm_congr (union_congr (hI.st n) (Same.refl _))).trans (absorb_left hI.wf (hI.sub n))
  refine h1.trans (Same.trans ?_ h2.symm)
  apply norm_congr
  refine ⟨fun e => ?_, fun c => ?_, fun x => ?_⟩ <;>
    simp only [union_lives, union_cells, union_dismissals, List.mem_append, drop, List.mem_filter,
      decide_eq_true_eq]
  · constructor
    · rintro (h | ⟨h, _⟩); exact Or.inl h; exact Or.inr h
    · rintro (h | h)
      · exact Or.inl h
      · by_cases hb : below F e.dot
        · exact Or.inl (hF.1 e (hT.1 e h) hb)
        · exact Or.inr ⟨h, fun h' => hb h'.1⟩
  · constructor
    · rintro (h | ⟨h, _⟩); exact Or.inl h; exact Or.inr h
    · rintro (h | h)
      · exact Or.inl h
      · by_cases hb : below F c.dot
        · exact Or.inl (hI.mem_of_copy (hT.2.1 c h) (hF.2.1 c (hT.2.1 c h) hb))
        · exact Or.inr ⟨h, fun h' => hb h'.1⟩
  · constructor
    · rintro (h | ⟨h, _⟩); exact Or.inl h; exact Or.inr h
    · rintro (h | h)
      · exact Or.inl h
      · by_cases hb : below F x.dot
        · exact Or.inl (hF.2.2 x (hT.2.2 x h) hb)
        · exact Or.inr ⟨h, fun h' => hb h'.1⟩

/-- 7a 的檢視版本（提案的寫法）。 -/
theorem receive_uncompacted_view {σ : Sys} (h : Reachable σ) (F : Frontier) (n : Node)
    (hF : StableFor σ F n) (T : State) (hT : Sub T σ.U) :
    SameView (receive F (σ.st n) T) (merge (σ.st n) T) :=
  sameView_of_same (receive_uncompacted h F n hF T hT)

/-! ## 壓實 -/

/-- 一次刪除或建立穩定了：自己的號碼與看過的號碼都 ≤ F。只對**這一列自己的**生命事件（`life2 = 0`）：
第二則筆記的生命事件在第二則筆記自己那一列壓實，這一列的狀態不丟它們（模型裡沒有第二則筆記那一列的壓實）。 -/
def stableLife (F : Frontier) (e : LifeEvent) : Prop :=
  e.life2 = 0 ∧ below F e.dot ∧ ∀ p ∈ e.seen, below F p.1
instance (F : Frontier) (e : LifeEvent) : Decidable (stableLife F e) := by
  unfold stableLife; infer_instance

/-- 一次按掉穩定了：以它自己的號碼判斷（第 2.12 節），按掉的格也都 ≤ F。 -/
def stableDismiss (F : Frontier) (x : DismissEvent) : Prop :=
  below F x.dot ∧ ∀ p ∈ x.items, below F p.1
instance (F : Frontier) (x : DismissEvent) : Decidable (stableDismiss F x) := by
  unfold stableDismiss; infer_instance

/-- 壓實過的狀態：一份狀態，加上永遠不丟的代數，與這一台照哪一條邊界壓實過（`horizon`）。
各台在不同時候和中心交換，握有的邊界可能不同；邊界跟著狀態走，收件時取兩邊的最大值。
沒壓實過的狀態邊界是 0（沒有任何號碼 `≤ 0`：真的寫入從 1 起）。 -/
structure CState where
  st : State
  keptLife : Nat
  horizon : Frontier

/-- 逐來源取最大值。 -/
def fmax (F G : Frontier) : Frontier := fun o => max (F o) (G o)

/-- 沒壓實過的狀態。 -/
def CState.plain (S : State) : CState := ⟨S, 0, fun _ => 0⟩

/-- 留下的代數在檢視裡的樣子：一個號碼沒有意義（`seq = 0`，真的寫入從 1 起）的紀錄。 -/
def floorDot : Dot := ⟨"", 0⟩

def withFloor (S : State) (l : Nat) : State := { S with lives := ⟨floorDot, l, 0, [], 0⟩ :: S.lives }

/-- 給檢視用的狀態。 -/
def CState.view (C : CState) : State := withFloor C.st C.keptLife

/-- 第 2.12 節：丟掉穩定的刪除與建立紀錄、穩定的按掉；格子不動；代數留著。 -/
def compact (F : Frontier) (S : State) : CState :=
  ⟨{ S with lives := S.lives.filter (fun e => decide (¬ stableLife F e)),
            dismissals := S.dismissals.filter (fun x => decide (¬ stableDismiss F x)) }, life S, F⟩

/-- 壓實過的狀態之間收件：邊界取兩邊的最大值 `G`，照 `G` 做 `receive`（`drop` 也用 `G`），
再照 `G` 壓實一次（兩台握的邊界不同時，收到的一方可能還留著照 `G` 已穩定的紀錄）；代數取合起來之後的代數。 -/
def creceive (C T : CState) : CState :=
  let G := fmax C.horizon T.horizon
  let M := receive G (withFloor C.st (max C.keptLife T.keptLife)) T.st
  ⟨{ M with lives := M.lives.filter (fun e => decide (e.dot ≠ floorDot ∧ ¬ stableLife G e)),
            dismissals := M.dismissals.filter (fun x => decide (¬ stableDismiss G x)) },
   life M, G⟩

/-- 壓實過的狀態「相同」：狀態元素相同、留下的代數相同、邊界相同。 -/
def CSame (C D : CState) : Prop :=
  C.st ≈ₛ D.st ∧ C.keptLife = D.keptLife ∧ ∀ o, C.horizon o = D.horizon o

/-! ## 性質 7b、7c 的前提：已知裝置、將來、穩定邊界 -/

/-- 只在已知裝置之間發生的一步（被移除的裝置送來的一律拒收，所以不在這裡）。 -/
inductive KStep (K : List Node) : Sys → Sys → Prop
  | create (σ : Sys) (n : Node) (fields : List (UnitName × Val)) : n ∈ K →
      ¬ alive (life (σ.st n)) → (fields.map Prod.fst).Nodup →
      KStep K σ (σ.localOp n (createN (σ.st n) (σ.newDot n) fields))
  | write (σ : Sys) (n : Node) (u : UnitName) (p : Payload) (two : Bool) : n ∈ K →
      alive (life (σ.st n)) → (two = true → alive (life2 (σ.st n))) →
      KStep K σ (σ.localOp n (writeN (σ.st n) (σ.newDot n) u p two))
  | purge (σ : Sys) (n : Node) : n ∈ K →
      alive (life (σ.st n)) → KStep K σ (σ.localOp n (purgeN (σ.st n) (σ.newDot n)))
  | create2 (σ : Sys) (n : Node) : n ∈ K →
      ¬ alive (life2 (σ.st n)) → KStep K σ (σ.localOp n (create2N (σ.st n) (σ.newDot n)))
  | purge2 (σ : Sys) (n : Node) : n ∈ K →
      alive (life2 (σ.st n)) → KStep K σ (σ.localOp n (purge2N (σ.st n) (σ.newDot n)))
  | dismiss (σ : Sys) (n : Node) (D : List Cell) : n ∈ K →
      (∀ c ∈ D, c ∈ rescue (σ.st n)) → KStep K σ (σ.localOp n (dismissN (σ.newDot n) D))
  | deliver (σ : Sys) (m n : Node) : m ∈ K → n ∈ K → KStep K σ (σ.deliver m n)

/-- 從 σ 走到 σ'（零步或多步，只在已知裝置之間）。 -/
inductive KFuture (K : List Node) : Sys → Sys → Prop
  | refl (σ : Sys) : KFuture K σ σ
  | step {σ σ' σ'' : Sys} : KFuture K σ σ' → KStep K σ' σ'' → KFuture K σ σ''

/-- 第 2.12 節的穩定邊界：對每一台已知裝置穩定，而且只涵蓋已經發出的號碼。 -/
def GoodFrontier (σ : Sys) (K : List Node) (F : Frontier) : Prop :=
  (∀ k ∈ K, StableFor σ F k) ∧ ∀ o, F o < σ.next o

/-! ## 證明 7b、7c 要用的系統事實 -/

/-- σ' 的宇宙裡每一筆，要嘛 σ 時就有，要嘛號碼是 σ 之後才發的；序號只會往上數。 -/
structure Older (σ σ' : Sys) : Prop where
  next : ∀ o, σ.next o ≤ σ'.next o
  lives : ∀ e ∈ σ'.U.lives, e ∈ σ.U.lives ∨ σ.next e.dot.origin ≤ e.dot.seq
  cells : ∀ c ∈ σ'.U.cells, c ∈ σ.U.cells ∨ σ.next c.dot.origin ≤ c.dot.seq
  dis : ∀ x ∈ σ'.U.dismissals, x ∈ σ.U.dismissals ∨ σ.next x.dot.origin ≤ x.dot.seq

theorem Older.refl (σ : Sys) : Older σ σ :=
  ⟨fun _ => Nat.le_refl _, fun _ h => Or.inl h, fun _ h => Or.inl h, fun _ h => Or.inl h⟩

theorem Older.trans {σ σ' σ'' : Sys} (h : Older σ σ') (h' : Older σ' σ'') : Older σ σ'' := by
  refine ⟨fun o => Nat.le_trans (h.next o) (h'.next o), fun e he => ?_, fun c hc => ?_,
    fun x hx => ?_⟩
  · rcases h'.lives e he with he | hle
    · exact h.lives e he
    · exact Or.inr (Nat.le_trans (h.next _) hle)
  · rcases h'.cells c hc with hc | hle
    · exact h.cells c hc
    · exact Or.inr (Nat.le_trans (h.next _) hle)
  · rcases h'.dis x hx with hx | hle
    · exact h.dis x hx
    · exact Or.inr (Nat.le_trans (h.next _) hle)

theorem localOp_older (σ : Sys) (n : Node) (N : State) (hN : AllDot N (σ.newDot n)) :
    Older σ (σ.localOp n N) := by
  have hnew : ∀ d, d = σ.newDot n → σ.next d.origin ≤ d.seq := by
    rintro d rfl; exact Nat.le_refl _
  refine ⟨fun o => ?_, fun e he => ?_, fun c hc => ?_, fun x hx => ?_⟩
  · simp only [Sys.localOp, upd]
    split
    · next h => subst h; omega
    · omega
  · simp only [Sys.localOp, union_lives, List.mem_append] at he
    exact he.imp id (fun he => hnew _ (hN.1 e he))
  · simp only [Sys.localOp, union_cells, List.mem_append] at hc
    exact hc.imp id (fun hc => hnew _ (hN.2.1 c hc))
  · simp only [Sys.localOp, union_dismissals, List.mem_append] at hx
    exact hx.imp id (fun hx => hnew _ (hN.2.2 x hx))

theorem step_older {σ σ' : Sys} (h : Step σ σ') : Older σ σ' := by
  cases h with
  | create n fields _ _ => exact localOp_older _ _ _ (createN_allDot _ _ _)
  | write n u p two _ _ => exact localOp_older _ _ _ (writeN_allDot _ _ _ _ _)
  | purge n _ => exact localOp_older _ _ _ (purgeN_allDot _ _)
  | create2 n _ => exact localOp_older _ _ _ (create2N_allDot _ _)
  | purge2 n _ => exact localOp_older _ _ _ (purge2N_allDot _ _)
  | dismiss n D _ => exact localOp_older _ _ _ (dismissN_allDot _ _)
  | deliver m n =>
    exact ⟨fun _ => Nat.le_refl _, fun _ h => Or.inl h, fun _ h => Or.inl h, fun _ h => Or.inl h⟩

theorem Future.older {σ σ' : Sys} (hf : Future σ σ') : Older σ σ' := by
  induction hf with
  | refl => exact Older.refl _
  | step _ hs ih => exact ih.trans (step_older hs)

theorem Future.U_grows {σ σ' : Sys} (hf : Future σ σ') : Sub σ.U σ'.U := by
  induction hf with
  | refl => exact Sub.refl _
  | step _ hs ih => exact ih.trans (step_grows hs).1

theorem KStep.step {K : List Node} {σ σ' : Sys} (h : KStep K σ σ') : Step σ σ' := by
  cases h with
  | create n fields _ h1 h2 => exact Step.create _ n fields h1 h2
  | write n u p two _ h1 h2 => exact Step.write _ n u p two h1 h2
  | purge n _ h1 => exact Step.purge _ n h1
  | create2 n _ h1 => exact Step.create2 _ n h1
  | purge2 n _ h1 => exact Step.purge2 _ n h1
  | dismiss n D _ h1 => exact Step.dismiss _ n D h1
  | deliver m n _ _ => exact Step.deliver _ m n

theorem KFuture.future {K : List Node} {σ σ' : Sys} (h : KFuture K σ σ') : Future σ σ' := by
  induction h with
  | refl => exact Future.refl _
  | step _ hs ih => exact Future.step ih hs.step

/-- 握有一次按掉，就握有讓按掉的那幾格那一代死掉的刪除。整份送達下這是不變條件
（`dismissDead_reachable`）；只送一部分時要靠提案第 2.12 節的 `after ≤ F` 保證（README「下一步」第 2 點）。 -/
def DismissDead (U R : State) : Prop :=
  ∀ x ∈ R.dismissals, ∀ z ∈ U.cells, (z.dot, z.unit) ∈ x.items → dead R z.gen ∨ dead2 R z.genOther

theorem DismissDead.union {U R R' : State} (h : DismissDead U R) (h' : DismissDead U R') :
    DismissDead U (union R R') := by
  intro x hx z hz hi
  rcases List.mem_append.mp hx with hx | hx
  · exact deadE_mono (fun e he => List.mem_append_left _ he) (h x hx z hz hi)
  · exact deadE_mono (fun e he => List.mem_append_right _ he) (h' x hx z hz hi)

theorem localOp_dismissDead {σ : Sys} (hI : Inv σ) (hDD : ∀ k, DismissDead σ.U (σ.R k))
    (n : Node) (N : State) (hN : AllDot N (σ.newDot n))
    (hnew : ∀ x ∈ N.dismissals, ∀ z ∈ (union σ.U N).cells, (z.dot, z.unit) ∈ x.items →
      dead (σ.R n) z.gen ∨ dead2 (σ.R n) z.genOther) :
    ∀ k, DismissDead (σ.localOp n N).U ((σ.localOp n N).R k) := by
  intro k x hx z hz hi
  have hsubR : ∀ e ∈ (σ.R k).lives, e ∈ ((σ.localOp n N).R k).lives := by
    intro e he
    by_cases hk : k = n
    · subst hk; simp only [Sys.localOp, upd_same]; exact List.mem_append_left _ he
    · simp only [Sys.localOp, upd_other _ _ hk]; exact he
  have hx' : x ∈ (σ.R k).dismissals ∨ (k = n ∧ x ∈ N.dismissals) := by
    by_cases hk : k = n
    · subst hk
      simp only [Sys.localOp, upd_same, union_dismissals, List.mem_append] at hx
      exact hx.imp id (fun h => ⟨rfl, h⟩)
    · simp only [Sys.localOp, upd_other _ _ hk] at hx; exact Or.inl hx
  have hz' : z ∈ (union σ.U N).cells := hz
  rcases hx' with hx' | ⟨rfl, hxN⟩
  · have hzU : z ∈ σ.U.cells := by
      rcases List.mem_append.mp hz' with hz' | hz'
      · exact hz'
      · exfalso
        apply hI.newDot_fresh n
        rw [← hN.2.1 z hz']
        exact dots_item ((hI.sub k).2.2 x hx') hi
    exact deadE_mono hsubR (hDD k x hx' z hzU hi)
  · exact deadE_mono hsubR (hnew x hxN z hz' hi)

/-- 整份送達下：握有一次按掉，就握有讓那幾格那一代死掉的刪除。 -/
theorem dismissDead_reachable {σ : Sys} (h : Reachable σ) : ∀ k, DismissDead σ.U (σ.R k) := by
  induction h with
  | init => intro k x hx; simp [Sys.init, State.empty] at hx
  | @step σ σ' hr hs ih =>
    have hI := inv_reachable hr
    cases hs with
    | create n fields _ _ =>
      exact localOp_dismissDead hI ih n _ (createN_allDot _ _ _) (by intro x hx; simp [createN] at hx)
    | write n u p two _ _ =>
      exact localOp_dismissDead hI ih n _ (writeN_allDot _ _ _ _ _) (by intro x hx; simp [writeN] at hx)
    | purge n _ =>
      exact localOp_dismissDead hI ih n _ (purgeN_allDot _ _) (by intro x hx; simp [purgeN] at hx)
    | create2 n _ =>
      exact localOp_dismissDead hI ih n _ (create2N_allDot _ _) (by intro x hx; simp [create2N] at hx)
    | purge2 n _ =>
      exact localOp_dismissDead hI ih n _ (purge2N_allDot _ _) (by intro x hx; simp [purge2N] at hx)
    | dismiss n D hD =>
      refine localOp_dismissDead hI ih n _ (dismissN_allDot _ _) ?_
      intro x hx z hz hi
      simp only [dismissN, List.mem_singleton] at hx; subst hx
      simp only [union_cells, dismissN, List.append_nil] at hz
      obtain ⟨c, hc, hci⟩ := mem_dismissItems.mp hi
      have hcr := hD c hc
      have hcst : c ∈ (σ.st n).cells := (mem_norm_cells.mp (rescue_sub hcr)).1
      have hdead : dead (σ.st n) c.gen ∨ dead2 (σ.st n) c.genOther := by
        simpa using (List.mem_filter.mp hcr).2
      have hdeadR : dead (σ.R n) c.gen ∨ dead2 (σ.R n) c.genOther :=
        deadE_mono (fun e he => ((hI.st n).1 e).mp he) hdead
      have hcU := hI.st_U hcst
      rcases hci with hci | ⟨d', hd', hci⟩
      · simp only [Prod.mk.injEq] at hci
        obtain ⟨-, -, hg, ho, -⟩ := bare_keys (hI.unique z hz c hcU hci.1 hci.2)
        rw [hg, ho]; exact hdeadR
      · simp only [Prod.mk.injEq] at hci
        obtain ⟨w, hw, hwd, hwu, hwg, hwo⟩ := hI.sawHeld c hcU d' hd'
        obtain ⟨-, -, hg, ho, -⟩ := bare_keys (hI.unique z hz w hw (hci.1.trans hwd.symm)
          (hci.2.trans hwu.symm))
        rw [hg, ho, hwg, hwo]; exact hdeadR
    | deliver m n =>
      intro k x hx z hz hi
      simp only [Sys.deliver] at hz hx ⊢
      by_cases hk : k = m
      · subst hk
        simp only [upd_same, union_dismissals, List.mem_append] at hx ⊢
        rcases hx with hx | hx
        · exact deadE_mono (fun e he => List.mem_append_left _ he) (ih k x hx z hz hi)
        · exact deadE_mono (fun e he => List.mem_append_right _ he) (ih n x hx z hz hi)
      · simp only [upd_other _ _ hk] at hx ⊢; exact ih k x hx z hz hi

/-! ## 穩定視界：收件一方的前提，與「壓實過的狀態代表哪些收到過的」 -/

/-- 穩定視界（提案第 2.8、2.12 節的 `F`），對收件的一方：宇宙裡每一個 `Dot ≤ F` 的元素，它都已經收到。
「送來的元素若在 `F` 之下，收件的一方一定已經握有」就是這一條。
這裡的格子是**原樣**在 `R` 裡（比 `StableFor` 的「收到某一份副本」強）：整份送達下兩者相等（`Inv.mem_of_copy`：同一個號碼的格一起到），
`horizon` 把 `GoodFrontier`（按副本）推成這一條；核心定理 `creceive_represents` 只用它，不碰副本。 -/
def Holds (F : Frontier) (U R : State) : Prop :=
  (∀ e ∈ U.lives, below F e.dot → e ∈ R.lives) ∧
  (∀ c ∈ U.cells, below F c.dot → c ∈ R.cells) ∧
  (∀ x ∈ U.dismissals, below F x.dot → x ∈ R.dismissals)

theorem Holds.union_left {F : Frontier} {U R R' : State} (h : Holds F U R) :
    Holds F U (union R R') :=
  ⟨fun e he hb => List.mem_append_left _ (h.1 e he hb),
   fun c hc hb => List.mem_append_left _ (h.2.1 c hc hb),
   fun x hx hb => List.mem_append_left _ (h.2.2 x hx hb)⟩

theorem below_fmax {F G : Frontier} {d : Dot} : below (fmax F G) d ↔ below F d ∨ below G d := by
  unfold below fmax; omega

theorem below_mono {F G : Frontier} (h : ∀ o, F o ≤ G o) {d : Dot} : below F d → below G d := by
  unfold below; have := h d.origin; omega

/-- 握有兩條邊界之下的全部，就握有它們的最大值之下的全部。 -/
theorem Holds.fmax {F G : Frontier} {U R : State} (hF : Holds F U R) (hG : Holds G U R) :
    Holds (fmax F G) U R := by
  refine ⟨fun e he hb => ?_, fun c hc hb => ?_, fun x hx hb => ?_⟩
  · rcases below_fmax.mp hb with hb | hb; exact hF.1 e he hb; exact hG.1 e he hb
  · rcases below_fmax.mp hb with hb | hb; exact hF.2.1 c hc hb; exact hG.2.1 c hc hb
  · rcases below_fmax.mp hb with hb | hb; exact hF.2.2 x hx hb; exact hG.2.2 x hx hb

theorem Holds.mono {F G : Frontier} {U R : State} (h : Holds F U R) (hle : ∀ o, G o ≤ F o) :
    Holds G U R :=
  ⟨fun e he hb => h.1 e he (below_mono hle hb), fun c hc hb => h.2.1 c hc (below_mono hle hb),
   fun x hx hb => h.2.2 x hx (below_mono hle hb)⟩

theorem stableLife_mono {F G : Frontier} (h : ∀ o, F o ≤ G o) {e : LifeEvent} :
    stableLife F e → stableLife G e :=
  fun ⟨h0, h1, h2⟩ => ⟨h0, below_mono h h1, fun d hd => below_mono h (h2 d hd)⟩

theorem stableDismiss_mono {F G : Frontier} (h : ∀ o, F o ≤ G o) {x : DismissEvent} :
    stableDismiss F x → stableDismiss G x :=
  fun ⟨h1, h2⟩ => ⟨below_mono h h1, fun p hp => below_mono h (h2 p hp)⟩

theorem le_fmax_left (F G : Frontier) : ∀ o, F o ≤ fmax F G o := fun _ => Nat.le_max_left _ _
theorem le_fmax_right (F G : Frontier) : ∀ o, G o ≤ fmax F G o := fun _ => Nat.le_max_right _ _

/-- 壓實過的 `C` 代表「收到過的」`R`：代數相同、格子就是 `R` 正規化後的格子、
紀錄是 `R` 的一部分，而且照 `C` 自己的邊界不穩定的一筆都沒丟。 -/
structure Represents (R : State) (C : CState) : Prop where
  lifeEq : max C.keptLife (life C.st) = life R
  cells : ∀ c, c ∈ C.st.cells ↔ c ∈ (norm R).cells
  livesSub : ∀ e ∈ C.st.lives, e ∈ R.lives
  livesSup : ∀ e ∈ R.lives, ¬ stableLife C.horizon e → e ∈ C.st.lives
  disSub : ∀ x ∈ C.st.dismissals, x ∈ R.dismissals
  disSup : ∀ x ∈ R.dismissals, ¬ stableDismiss C.horizon x → x ∈ C.st.dismissals

/-- 完全壓實：留下的代數就是 `R` 的代數，照自己的邊界穩定的紀錄一筆都不留。 -/
structure Exact (R : State) (C : CState) : Prop where
  kept : C.keptLife = life R
  lives : ∀ e ∈ C.st.lives, ¬ stableLife C.horizon e
  dis : ∀ x ∈ C.st.dismissals, ¬ stableDismiss C.horizon x

theorem life_withFloor (S : State) (l : Nat) : life (withFloor S l) = max l (life S) := rfl

theorem life_union (S T : State) : life (union S T) = max (life S) (life T) := by
  apply Nat.le_antisymm
  · refine maxLife_le (fun e he => ?_)
    rcases List.mem_append.mp he with h | h
    · exact Nat.le_trans (le_life h) (Nat.le_max_left _ _)
    · exact Nat.le_trans (le_life h) (Nat.le_max_right _ _)
  · exact Nat.max_le.mpr ⟨life_mono (fun _ h => List.mem_append_left _ h),
      life_mono (fun _ h => List.mem_append_right _ h)⟩

/-- 兩份「正規化後的格子」相同的一般條件：`M` 的格子都在 `Y` 裡、`Y` 的頭都在 `M` 裡、
`M` 裡的格子在兩邊被結束的情形相同。被取代的部分由 `descent` 一路往上找頭處理。 -/
theorem norm_equiv {U Y M : State} (hU : WF U) (hY : Sub Y U)
    (hsub : ∀ c ∈ M.cells, c ∈ Y.cells) (hend : ∀ c ∈ M.cells, ended M c ↔ ended Y c)
    (ha : ∀ c ∈ (norm Y).cells, c ∈ M.cells) :
    ∀ c, c ∈ (norm M).cells ↔ c ∈ (norm Y).cells := by
  intro c
  constructor
  · intro hc
    obtain ⟨hcM, hns, hne, hsh⟩ := mem_norm_cells.mp hc
    have hneY : ¬ ended Y c := fun h => hne ((hend c hcM).mpr h)
    have hnsY : ¬ superseded Y c := by
      intro hs
      obtain ⟨h, hhY, hu, hg, ho, hd, hnsh, hshh⟩ := descent hU hY.2.1 hs
      by_cases heh : ended Y h
      · exact hneY (ended_down hU hY hhY hu hg ho hd heh)
      · exact hns ⟨h, ha h (mem_norm_cells.mpr ⟨hhY, hnsh, heh, hshh⟩), hu, hg, ho, hd⟩
    refine mem_norm_cells.mpr ⟨hsub c hcM, hnsY, hneY, ?_⟩
    rintro ⟨hv, c', hc', hcv, hb⟩
    -- 有值的那份在 `Y`：它被正規化留下（那它也在 `M`），或被取代／結束（那 `c` 也一樣）
    refine hsh ⟨hv, c', ha c' (mem_norm_cells.mpr ⟨hc', fun hs => ?_, fun he => ?_, fun hs => ?_⟩), hcv, hb⟩
    · exact hnsY ((superseded_bare hb).mp hs)
    · exact hneY ((ended_bare hb).mp he)
    · rw [hs.1] at hcv; exact Bool.noConfusion hcv
  · intro hc
    have hcM := ha c hc
    obtain ⟨_, hns, hne, hsh⟩ := mem_norm_cells.mp hc
    exact mem_norm_cells.mpr ⟨hcM, fun hs => hns (superseded_mono hsub hs),
      fun he => hne ((hend c hcM).mp he), fun hs => hsh (shadowed_mono hsub hs)⟩

/-! ### `creceive` 裡合起來的那一份 -/

def recvFloor (C T : CState) : Nat := max C.keptLife T.keptLife

/-- `creceive` 用的邊界：兩邊的最大值。 -/
def hor (C T : CState) : Frontier := fmax C.horizon T.horizon

/-- `creceive` 正規化之前的聯集。 -/
def mu (C T : CState) : State :=
  union (withFloor C.st (recvFloor C T)) (drop (hor C T) (withFloor C.st (recvFloor C T)) T.st)

section Mu
variable {C T : CState}

theorem creceive_st_lives : (creceive C T).st.lives = (mu C T).lives.filter
    (fun e => decide (e.dot ≠ floorDot ∧ ¬ stableLife (hor C T) e)) := rfl
theorem creceive_st_cells : (creceive C T).st.cells = (norm (mu C T)).cells := rfl
theorem creceive_st_dis : (creceive C T).st.dismissals =
    (mu C T).dismissals.filter (fun x => decide (¬ stableDismiss (hor C T) x)) := rfl
theorem creceive_kept : (creceive C T).keptLife = life (mu C T) := rfl
theorem creceive_horizon : (creceive C T).horizon = hor C T := rfl

theorem mu_lives_cases {e : LifeEvent} (h : e ∈ (mu C T).lives) :
    e = ⟨floorDot, recvFloor C T, 0, [], 0⟩ ∨ e ∈ C.st.lives ∨ e ∈ T.st.lives := by
  simp only [mu, union_lives, withFloor, drop, List.mem_append, List.mem_cons, List.mem_filter] at h
  rcases h with (h | h) | ⟨h, _⟩
  · exact Or.inl h
  · exact Or.inr (Or.inl h)
  · exact Or.inr (Or.inr h)

theorem floor_mem_mu : (⟨floorDot, recvFloor C T, 0, [], 0⟩ : LifeEvent) ∈ (mu C T).lives := by
  simp [mu, union_lives, withFloor]

theorem C_lives_mem_mu {e : LifeEvent} (h : e ∈ C.st.lives) : e ∈ (mu C T).lives := by
  simp only [mu, union_lives, withFloor, List.mem_append, List.mem_cons]
  exact Or.inl (Or.inr h)

theorem T_lives_mem_mu {e : LifeEvent} (h : e ∈ T.st.lives)
    (hb : below (hor C T) e.dot → e ∈ C.st.lives) : e ∈ (mu C T).lives := by
  by_cases hbe : below (hor C T) e.dot
  · exact C_lives_mem_mu (hb hbe)
  · simp only [mu, union_lives, drop, List.mem_append, List.mem_filter]
    exact Or.inr ⟨h, by simp [hbe]⟩

theorem mu_cells_cases {c : Cell} (h : c ∈ (mu C T).cells) :
    c ∈ C.st.cells ∨ (c ∈ T.st.cells ∧ (below (hor C T) c.dot → HasCopy C.st c)) := by
  simp only [mu, union_cells, withFloor, drop, List.mem_append, List.mem_filter,
    decide_eq_true_eq] at h
  rcases h with h | ⟨h1, h2⟩
  · exact Or.inl h
  · exact Or.inr ⟨h1, fun hb => Classical.byContradiction fun hn => h2 ⟨hb, hn⟩⟩

theorem C_cells_mem_mu {c : Cell} (h : c ∈ C.st.cells) : c ∈ (mu C T).cells := by
  simp only [mu, union_cells, withFloor, List.mem_append]
  exact Or.inl h

theorem T_cells_mem_mu {c : Cell} (h : c ∈ T.st.cells)
    (hb : below (hor C T) c.dot → HasCopy C.st c) : c ∈ (mu C T).cells := by
  simp only [mu, union_cells, drop, List.mem_append, List.mem_filter, decide_eq_true_eq]
  refine Or.inr ⟨h, fun ⟨hbe, hn⟩ => hn (hb hbe)⟩

theorem mu_dis_cases {x : DismissEvent} (h : x ∈ (mu C T).dismissals) :
    x ∈ C.st.dismissals ∨ x ∈ T.st.dismissals := by
  simp only [mu, union_dismissals, withFloor, drop, List.mem_append, List.mem_filter] at h
  exact h.imp id (fun h => h.1)

theorem C_dis_mem_mu {x : DismissEvent} (h : x ∈ C.st.dismissals) : x ∈ (mu C T).dismissals := by
  simp only [mu, union_dismissals, withFloor, List.mem_append]
  exact Or.inl h

theorem T_dis_mem_mu {x : DismissEvent} (h : x ∈ T.st.dismissals)
    (hb : below (hor C T) x.dot → x ∈ C.st.dismissals) : x ∈ (mu C T).dismissals := by
  by_cases hbe : below (hor C T) x.dot
  · exact C_dis_mem_mu (hb hbe)
  · simp only [mu, union_dismissals, drop, List.mem_append, List.mem_filter]
    exact Or.inr ⟨h, by simp [hbe]⟩

end Mu

/-! ### 核心：在穩定視界之下收件，結果代表兩邊收到過的聯集 -/

/-- 7b、7c 的前提版（核心）。前提：
* 宇宙 `U` 滿足 `WF`，裡面沒有「留下的代數」那個號碼（`floorDot`）；
* `C₁`、`C₂` 分別代表收到過的 `R₁`、`R₂`（`Represents`，各照自己的邊界），兩者都在 `U` 裡；
* **收件的一方**（`R₁`）在穩定視界之下：`U` 裡每一個 `Dot` 在兩邊邊界的最大值之下的元素它都握有
  （`Holds`），而且握有一次按掉就握有讓那一代死掉的刪除（`DismissDead`）。
結論：收件的結果代表 `R₁ ∪ R₂`；也就是和「兩邊都沒壓實、直接合併」得到同樣的格子與代數。
送件的一方不需要任何前提；兩邊的邊界可以不同。 -/
theorem creceive_represents {U R₁ R₂ : State} {C₁ C₂ : CState}
    (hU : WF U) (hfl : ∀ e ∈ U.lives, e.dot ≠ floorDot) (h₁U : Sub R₁ U) (h₂U : Sub R₂ U)
    (hH : Holds (hor C₁ C₂) U R₁) (hD : DismissDead U R₁)
    (h₁ : Represents R₁ C₁) (h₂ : Represents R₂ C₂) :
    Represents (union R₁ R₂) (creceive C₁ C₂) := by
  have hYU : Sub (union R₁ R₂) U := union_sub h₁U h₂U
  have m₁ := le_fmax_left C₁.horizon C₂.horizon
  have m₂ := le_fmax_right C₁.horizon C₂.horizon
  -- 收到過、而照 G 不穩定的紀錄，一定在聯集 mu 裡
  have liveIn : ∀ e ∈ (union R₁ R₂).lives, ¬ stableLife (hor C₁ C₂) e → e ∈ (mu C₁ C₂).lives := by
    intro e he hns
    have hns₁ : ¬ stableLife C₁.horizon e := fun h => hns (stableLife_mono m₁ h)
    rcases List.mem_append.mp he with he | he
    · exact C_lives_mem_mu (h₁.livesSup e he hns₁)
    · exact T_lives_mem_mu (h₂.livesSup e he (fun h => hns (stableLife_mono m₂ h)))
        (fun hb => h₁.livesSup e (hH.1 e (h₂U.1 e he) hb) hns₁)
  have disIn : ∀ x ∈ (union R₁ R₂).dismissals, ¬ stableDismiss (hor C₁ C₂) x →
      x ∈ (mu C₁ C₂).dismissals := by
    intro x hx hns
    have hns₁ : ¬ stableDismiss C₁.horizon x := fun h => hns (stableDismiss_mono m₁ h)
    rcases List.mem_append.mp hx with hx | hx
    · exact C_dis_mem_mu (h₁.disSup x hx hns₁)
    · exact T_dis_mem_mu (h₂.disSup x hx (fun h => hns (stableDismiss_mono m₂ h)))
        (fun hb => h₁.disSup x (hH.2.2 x (h₂U.2.2 x hx) hb) hns₁)
  have cellBelow : ∀ c ∈ (mu C₁ C₂).cells, below (hor C₁ C₂) c.dot → HasCopy C₁.st c := by
    intro c hc hb
    rcases mu_cells_cases hc with h | ⟨_, h⟩
    · exact HasCopy.of_mem h
    · exact h hb
  have cellY : ∀ c ∈ (mu C₁ C₂).cells, c ∈ (union R₁ R₂).cells := by
    intro c hc
    rcases mu_cells_cases hc with h | ⟨h, _⟩
    · exact List.mem_append_left _ (mem_norm_cells.mp ((h₁.cells c).mp h)).1
    · exact List.mem_append_right _ (mem_norm_cells.mp ((h₂.cells c).mp h)).1
  have livesY : ∀ e ∈ (mu C₁ C₂).lives, e.dot ≠ floorDot → e ∈ (union R₁ R₂).lives := by
    intro e he hne
    rcases mu_lives_cases he with rfl | h | h
    · exact absurd rfl hne
    · exact List.mem_append_left _ (h₁.livesSub e h)
    · exact List.mem_append_right _ (h₂.livesSub e h)
  have disY : ∀ x ∈ (mu C₁ C₂).dismissals, x ∈ (union R₁ R₂).dismissals := by
    intro x hx
    rcases mu_dis_cases hx with h | h
    · exact List.mem_append_left _ (h₁.disSub x h)
    · exact List.mem_append_right _ (h₂.disSub x h)
  -- 代數
  have hk₁ := h₁.lifeEq
  have hk₂ := h₂.lifeEq
  have hfloor : recvFloor C₁ C₂ ≤ life (mu C₁ C₂) := le_life floor_mem_mu
  have hR₁ : life R₁ ≤ life (mu C₁ C₂) := by
    have : life C₁.st ≤ life (mu C₁ C₂) := life_mono (fun e he => C_lives_mem_mu he)
    unfold recvFloor at hfloor; omega
  have hR₂ : life R₂ ≤ life (mu C₁ C₂) := by
    have : life C₂.st ≤ life (mu C₁ C₂) := by
      refine maxLife_le (fun e he => ?_)
      by_cases hb : below (hor C₁ C₂) e.dot
      · exact Nat.le_trans (le_life (hH.1 e (h₂U.1 e (h₂.livesSub e he)) hb)) hR₁
      · exact le_life (T_lives_mem_mu he (fun h => absurd h hb))
    unfold recvFloor at hfloor; omega
  have hlife : life (mu C₁ C₂) = life (union R₁ R₂) := by
    rw [life_union]
    apply Nat.le_antisymm
    · refine maxLife_le (fun e he => ?_)
      rcases mu_lives_cases he with rfl | h | h
      · show recvFloor C₁ C₂ ≤ _
        unfold recvFloor; omega
      · have := le_life (h₁.livesSub e h); omega
      · have := le_life (h₂.livesSub e h); omega
    · exact Nat.max_le.mpr ⟨hR₁, hR₂⟩
  have hdead : ∀ g, dead (mu C₁ C₂) g ↔ dead (union R₁ R₂) g := fun g => by
    unfold dead; rw [hlife]
  -- 第二則筆記的代數：它的生命事件從不穩定（不在這一列壓實），所以一筆都沒丟
  have hlife2 : life2 (mu C₁ C₂) = life2 (union R₁ R₂) := by
    apply Nat.le_antisymm
    · refine maxLife2_le (fun e he => ?_)
      rcases mu_lives_cases he with rfl | h | h
      · exact Nat.zero_le _
      · exact le_maxLife2 (List.mem_append_left _ (h₁.livesSub e h))
      · exact le_maxLife2 (List.mem_append_right _ (h₂.livesSub e h))
    · refine maxLife2_le (fun e he => ?_)
      by_cases h0 : e.life2 = 0
      · rw [h0]; exact Nat.zero_le _
      · exact le_maxLife2 (liveIn e he (fun hs => h0 hs.1))
  have hdead2 : ∀ g, dead2 (mu C₁ C₂) g ↔ dead2 (union R₁ R₂) g := fun g => by
    unfold dead2; rw [hlife2]
  -- 被結束：mu 裡的見證都在 R₁ ∪ R₂ 裡（留下的代數那一筆沒有 `seen`）
  have seenY : ∀ e ∈ (mu C₁ C₂).lives, ∀ p ∈ e.seen, e ∈ (union R₁ R₂).lives := by
    intro e he p hes
    rcases mu_lives_cases he with rfl | h | h
    · simp at hes
    · exact List.mem_append_left _ (h₁.livesSub e h)
    · exact List.mem_append_right _ (h₂.livesSub e h)
  have endY : ∀ c, ended (mu C₁ C₂) c → ended (union R₁ R₂) c := by
    rintro c (⟨hd, hw⟩ | ⟨hd, hw⟩)
    · refine Or.inl ⟨(hdead _).mp hd, ?_⟩
      rcases hw with ⟨e, he, hel, hes⟩ | ⟨x, hx, hxi⟩
      · exact Or.inl ⟨e, seenY e he _ hes, hel, hes⟩
      · exact Or.inr ⟨x, disY x hx, hxi⟩
    · refine Or.inr ⟨(hdead2 _).mp hd, ?_⟩
      rcases hw with ⟨e, he, hel, hes⟩ | ⟨x, hx, hxi⟩
      · exact Or.inl ⟨e, seenY e he _ hes, hel, hes⟩
      · exact Or.inr ⟨x, disY x hx, hxi⟩
  -- 反方向：被壓實丟掉的見證，照 G 是穩定的，只可能結束 G 之下的格；
  -- 那種格收件的一方早就結束了，不會在 mu 裡
  have endMu : ∀ c ∈ (mu C₁ C₂).cells, ended (union R₁ R₂) c → ended (mu C₁ C₂) c := by
    intro c hc hen
    have notEnded : below (hor C₁ C₂) c.dot → ¬ ended R₁ c := fun hb hen => by
      obtain ⟨c', hc', hbare⟩ := cellBelow c hc hb
      exact (mem_norm_cells.mp ((h₁.cells c').mp hc')).2.2.1 ((ended_bare hbare).mpr hen)
    -- 被按掉：穩定的按掉只可能按掉 G 之下的格，那一格在收件的一方已經結束
    have disMu : dismissed (union R₁ R₂) (c.dot, c.unit) → dismissed (mu C₁ C₂) (c.dot, c.unit) := by
      rintro ⟨x, hx, hxi⟩
      by_cases hs : stableDismiss (hor C₁ C₂) x
      · exfalso
        have hb : below (hor C₁ C₂) c.dot := hs.2 _ hxi
        have hxR₁ := hH.2.2 x (hYU.2.2 x hx) hs.1
        rcases hD x hxR₁ c (hYU.2.1 c (cellY c hc)) hxi with hdR | hdR
        · exact notEnded hb (Or.inl ⟨hdR, Or.inr ⟨x, hxR₁, hxi⟩⟩)
        · exact notEnded hb (Or.inr ⟨hdR, Or.inr ⟨x, hxR₁, hxi⟩⟩)
      · exact ⟨x, disIn x hx hs, hxi⟩
    rcases hen with ⟨hd, hw⟩ | ⟨hd, hw⟩
    · refine Or.inl ⟨(hdead _).mpr hd, ?_⟩
      rcases hw with ⟨e, he, hel, hes⟩ | hdis
      · by_cases hs : stableLife (hor C₁ C₂) e
        · exfalso
          have hb : below (hor C₁ C₂) c.dot := hs.2.2 _ hes
          have heR₁ : e ∈ R₁.lives := hH.1 e (hYU.1 e he) hs.2.1
          have hdR : dead R₁ c.gen := by
            unfold dead; have := le_life heR₁; omega
          exact notEnded hb (Or.inl ⟨hdR, Or.inl ⟨e, heR₁, hel, hes⟩⟩)
        · exact Or.inl ⟨e, liveIn e he hs, hel, hes⟩
      · exact Or.inr (disMu hdis)
    · refine Or.inr ⟨(hdead2 _).mpr hd, ?_⟩
      rcases hw with ⟨e, he, hel, hes⟩ | hdis
      · -- 第二則筆記的刪除從不穩定，一定還在
        have h0 : e.life2 ≠ 0 := by have := hd.1; omega
        exact Or.inl ⟨e, liveIn e he (fun hs => h0 hs.1), hel, hes⟩
      · exact Or.inr (disMu hdis)
  -- R₁ ∪ R₂ 的頭都在 mu 裡
  have toMu : ∀ c ∈ (norm (union R₁ R₂)).cells, c ∈ (mu C₁ C₂).cells := by
    intro c hc
    obtain ⟨hcY, hns, hne, hsh⟩ := mem_norm_cells.mp hc
    have inC₁ : c ∈ R₁.cells → c ∈ C₁.st.cells := fun h => (h₁.cells c).mpr (mem_norm_cells.mpr
      ⟨h, fun hs => hns (superseded_mono (fun x hx => List.mem_append_left _ hx) hs),
       fun he => hne (ended_mono (fun e he => List.mem_append_left _ he)
         (fun x hx => List.mem_append_left _ hx) he),
       fun hs => hsh (shadowed_mono (fun x hx => List.mem_append_left _ hx) hs)⟩)
    rcases List.mem_append.mp hcY with h | h
    · exact C_cells_mem_mu (inC₁ h)
    · have hc₂ : c ∈ C₂.st.cells := (h₂.cells c).mpr (mem_norm_cells.mpr
        ⟨h, fun hs => hns (superseded_mono (fun x hx => List.mem_append_right _ hx) hs),
         fun he => hne (ended_mono (fun e he => List.mem_append_right _ he)
           (fun x hx => List.mem_append_right _ hx) he),
         fun hs => hsh (shadowed_mono (fun x hx => List.mem_append_right _ hx) hs)⟩)
      exact T_cells_mem_mu hc₂ (fun hb => HasCopy.of_mem (inC₁ (hH.2.1 c (h₂U.2.1 c h) hb)))
  have hcells := norm_equiv hU hYU cellY (fun c hc => ⟨endY c, endMu c hc⟩) toMu
  refine ⟨?_, fun c => ?_, fun e he => ?_, fun e he hns => ?_, fun x hx => ?_,
    fun x hx hns => ?_⟩
  · rw [creceive_kept, ← hlife]
    have hres : life (creceive C₁ C₂).st ≤ life (mu C₁ C₂) :=
      life_mono (fun e he => by rw [creceive_st_lives] at he; exact (List.mem_filter.mp he).1)
    omega
  · rw [creceive_st_cells]; exact hcells c
  · rw [creceive_st_lives] at he
    obtain ⟨he, hne⟩ := List.mem_filter.mp he
    exact livesY e he (of_decide_eq_true hne).1
  · rw [creceive_horizon] at hns
    rw [creceive_st_lives]
    exact List.mem_filter.mpr ⟨liveIn e he hns, decide_eq_true ⟨hfl e (hYU.1 e he), hns⟩⟩
  · rw [creceive_st_dis] at hx; exact disY x (List.mem_filter.mp hx).1
  · rw [creceive_horizon] at hns
    rw [creceive_st_dis]
    exact List.mem_filter.mpr ⟨disIn x hx hns, decide_eq_true hns⟩

/-- 收件的結果一定完全壓實（照兩邊邊界的最大值）；代數是兩邊收到過的代數。 -/
theorem creceive_exact {U R₁ R₂ : State} {C₁ C₂ : CState} (h₂U : Sub R₂ U)
    (hH : Holds (hor C₁ C₂) U R₁)
    (h₁ : Represents R₁ C₁) (h₂ : Represents R₂ C₂) :
    Exact (union R₁ R₂) (creceive C₁ C₂) := by
  refine ⟨?_, fun e he => ?_, fun x hx => ?_⟩
  · -- 代數：和核心定理同一個算法
    rw [creceive_kept]
    have hk₁ := h₁.lifeEq
    have hk₂ := h₂.lifeEq
    have hfloor : recvFloor C₁ C₂ ≤ life (mu C₁ C₂) := le_life floor_mem_mu
    have hR₁ : life R₁ ≤ life (mu C₁ C₂) := by
      have : life C₁.st ≤ life (mu C₁ C₂) := life_mono (fun e he => C_lives_mem_mu he)
      unfold recvFloor at hfloor; omega
    have hR₂ : life R₂ ≤ life (mu C₁ C₂) := by
      have : life C₂.st ≤ life (mu C₁ C₂) := by
        refine maxLife_le (fun e he => ?_)
        by_cases hb : below (hor C₁ C₂) e.dot
        · exact Nat.le_trans (le_life (hH.1 e (h₂U.1 e (h₂.livesSub e he)) hb)) hR₁
        · exact le_life (T_lives_mem_mu he (fun h => absurd h hb))
      unfold recvFloor at hfloor; omega
    rw [life_union]
    apply Nat.le_antisymm
    · refine maxLife_le (fun e he => ?_)
      rcases mu_lives_cases he with rfl | h | h
      · show recvFloor C₁ C₂ ≤ _
        unfold recvFloor; omega
      · have := le_life (h₁.livesSub e h); omega
      · have := le_life (h₂.livesSub e h); omega
    · exact Nat.max_le.mpr ⟨hR₁, hR₂⟩
  · rw [creceive_st_lives] at he
    exact (of_decide_eq_true (List.mem_filter.mp he).2).2
  · rw [creceive_st_dis] at hx
    exact of_decide_eq_true (List.mem_filter.mp hx).2

/-- 代表同一批收到過的、邊界相同、而且都完全壓實的兩份，`CSame`。 -/
theorem csame_of {R R' : State} {C D : CState} (hRR : R ≈ₛ R') (hH : ∀ o, C.horizon o = D.horizon o)
    (hC : Represents R C) (eC : Exact R C) (hD : Represents R' D) (eD : Exact R' D) :
    CSame C D := by
  have hHe : C.horizon = D.horizon := funext hH
  refine ⟨⟨fun e => ⟨fun he => ?_, fun he => ?_⟩, fun c => ?_, fun x => ⟨fun hx => ?_, fun hx => ?_⟩⟩,
    ?_, hH⟩
  · exact hD.livesSup e ((hRR.1 e).mp (hC.livesSub e he)) (hHe ▸ eC.lives e he)
  · exact hC.livesSup e ((hRR.1 e).mpr (hD.livesSub e he)) (hHe ▸ eD.lives e he)
  · rw [hC.cells c, hD.cells c]; exact (norm_congr hRR).2.1 c
  · exact hD.disSup x ((hRR.2.2 x).mp (hC.disSub x hx)) (hHe ▸ eC.dis x hx)
  · exact hC.disSup x ((hRR.2.2 x).mpr (hD.disSub x hx)) (hHe ▸ eD.dis x hx)
  · rw [eC.kept, eD.kept]; exact life_congr hRR

/-- 檢視只看兩則筆記的代數與正規化後的格子。 -/
theorem sameView_of {S T : State} (hl : life S = life T) (hl2 : life2 S = life2 T)
    (hc : ∀ c, c ∈ (norm S).cells ↔ c ∈ (norm T).cells) : SameView S T := by
  have hdead : ∀ g, dead S g ↔ dead T g := fun g => by unfold dead; rw [hl]
  have hdead2 : ∀ g, dead2 S g ↔ dead2 T g := fun g => by unfold dead2; rw [hl2]
  refine ⟨by unfold existsNow; rw [hl], by unfold currentGen; rw [hl], fun u c => ?_, fun c => ?_,
    fun c => ?_⟩
  · simp only [heads, currentGen, currentGen2, List.mem_filter, hl, hl2, hc c]
  · simp only [rescue, List.mem_filter, hc c, decide_eq_true_eq, hdead, hdead2]
  · simp only [pending, currentGen, currentGen2, List.mem_filter, hl, hl2, hc c]

theorem life_view {R : State} {C : CState} (hR : Represents R C) : life C.view = life R := by
  unfold CState.view; rw [life_withFloor]; exact hR.lifeEq

/-- 第二則筆記的代數，壓實前後相同：它的生命事件從不穩定，一筆都沒丟。 -/
theorem life2_view {R : State} {C : CState} (hR : Represents R C) : life2 C.view = life2 R := by
  apply Nat.le_antisymm
  · refine maxLife2_le (fun e he => ?_)
    simp only [CState.view, withFloor, List.mem_cons] at he
    rcases he with rfl | he
    · exact Nat.zero_le _
    · exact le_maxLife2 (hR.livesSub e he)
  · refine maxLife2_le (fun e he => ?_)
    by_cases h0 : e.life2 = 0
    · rw [h0]; exact Nat.zero_le _
    · exact le_maxLife2 (show e ∈ C.view.lives from
        List.mem_cons_of_mem _ (hR.livesSup e he (fun hs => h0 hs.1)))

theorem view_cells {R : State} {C : CState} (hR : Represents R C) :
    ∀ c, c ∈ (norm C.view).cells ↔ c ∈ (norm R).cells := by
  intro c
  rw [mem_norm_cells]
  constructor
  · rintro ⟨hc, -, -⟩; exact (hR.cells c).mp hc
  · intro hc
    obtain ⟨_, hns, hne, hsh⟩ := mem_norm_cells.mp hc
    have hsub : ∀ x ∈ C.view.cells, x ∈ R.cells := fun x hx =>
      (mem_norm_cells.mp ((hR.cells x).mp hx)).1
    have seenR : ∀ e ∈ C.view.lives, ∀ p ∈ e.seen, e ∈ R.lives := by
      intro e he p hes
      simp only [CState.view, withFloor, List.mem_cons] at he
      rcases he with rfl | he
      · simp at hes
      · exact hR.livesSub e he
    refine ⟨(hR.cells c).mpr hc, fun hs => hns (superseded_mono hsub hs), ?_,
      fun hs => hsh (shadowed_mono hsub hs)⟩
    rintro (⟨hd, hw⟩ | ⟨hd, hw⟩)
    · apply hne
      have hdR : dead R c.gen := by unfold dead at hd ⊢; rw [← life_view hR]; exact hd
      refine Or.inl ⟨hdR, ?_⟩
      rcases hw with ⟨e, he, hel, hes⟩ | ⟨x, hx, hxi⟩
      · exact Or.inl ⟨e, seenR e he _ hes, hel, hes⟩
      · exact Or.inr ⟨x, hR.disSub x hx, hxi⟩
    · apply hne
      have hdR : dead2 R c.genOther := by unfold dead2 at hd ⊢; rw [← life2_view hR]; exact hd
      refine Or.inr ⟨hdR, ?_⟩
      rcases hw with ⟨e, he, hel, hes⟩ | ⟨x, hx, hxi⟩
      · exact Or.inl ⟨e, seenR e he _ hes, hel, hes⟩
      · exact Or.inr ⟨x, hR.disSub x hx, hxi⟩

/-! ### 系統裡的狀態都符合前提 -/

theorem floorFree {σ : Sys} (hI : Inv σ) : ∀ e ∈ σ.U.lives, e.dot ≠ floorDot := fun e he hd => by
  have := hI.pos e.dot (Or.inl ⟨e, he, Or.inl rfl⟩)
  rw [hd] at this; simp [floorDot] at this

/-- 第 k 台照 F 壓實自己的狀態：代表它收到過的、而且完全壓實。 -/
theorem represents_compact {σ : Sys} (h : Reachable σ) (F : Frontier) (k : Node) :
    Represents (σ.R k) (compact F (σ.st k)) ∧ Exact (σ.R k) (compact F (σ.st k)) := by
  have hI := inv_reachable h
  have hl := hI.life_st k
  have hle : life (compact F (σ.st k)).st ≤ life (σ.st k) :=
    life_mono (fun e he => (List.mem_filter.mp he).1)
  refine ⟨⟨?_, fun c => (hI.st k).2.1 c, fun e he => ?_, fun e he hns => ?_, fun x hx => ?_,
    fun x hx hns => ?_⟩, ⟨hl, fun e he => ?_, fun x hx => ?_⟩⟩
  · show max (life (σ.st k)) _ = _
    omega
  · exact ((hI.st k).1 e).mp (List.mem_filter.mp he).1
  · exact List.mem_filter.mpr ⟨((hI.st k).1 e).mpr he, decide_eq_true hns⟩
  · exact ((hI.st k).2.2 x).mp (List.mem_filter.mp hx).1
  · exact List.mem_filter.mpr ⟨((hI.st k).2.2 x).mpr hx, decide_eq_true hns⟩
  · exact of_decide_eq_true (List.mem_filter.mp he).2
  · exact of_decide_eq_true (List.mem_filter.mp hx).2

/-- 沒壓實的狀態也代表它收到過的。 -/
theorem represents_plain {σ : Sys} (h : Reachable σ) (k : Node) :
    Represents (σ.R k) (CState.plain (σ.st k)) := by
  have hI := inv_reachable h
  refine ⟨?_, fun c => (hI.st k).2.1 c, fun e he => ((hI.st k).1 e).mp he,
    fun e he _ => ((hI.st k).1 e).mpr he, fun x hx => ((hI.st k).2.2 x).mp hx,
    fun x hx _ => ((hI.st k).2.2 x).mpr hx⟩
  show max 0 (life (σ.st k)) = _
  rw [hI.life_st k]; exact Nat.zero_max _

/-- 好邊界在將來仍是好邊界：之後新發的號碼都比 F 大，已知裝置收到過的只會變多。
所以「F 在 σ 時是好邊界」等於說「σ 在 F 變好之後」。 -/
theorem goodFrontier_future {σ σ' : Sys} {K : List Node} {F : Frontier}
    (hF : GoodFrontier σ K F) (hf : Future σ σ') : GoodFrontier σ' K F := by
  have hold := hf.older
  have old : ∀ {d : Dot}, below F d → σ.next d.origin ≤ d.seq → False := fun {d} hb hle => by
    have := hF.2 d.origin; unfold below at hb; omega
  refine ⟨fun k hk => ⟨fun e he hb => ?_, fun c hc hb => ?_, fun x hx hb => ?_⟩,
    fun o => Nat.lt_of_lt_of_le (hF.2 o) (hold.next o)⟩
  · exact (hf.grows k).1 e ((hF.1 k hk).1 e ((hold.lives e he).resolve_right (old hb)) hb)
  · exact HasCopy.mono (hf.grows k) ((hF.1 k hk).2.1 c ((hold.cells c hc).resolve_right (old hb)) hb)
  · exact (hf.grows k).2.2 x ((hF.1 k hk).2.2 x ((hold.dis x hx).resolve_right (old hb)) hb)

/-- 系統裡的穩定視界：σ 時第 k 台收到過的，放在更晚的 σ' 的宇宙裡看，
仍在宇宙裡、仍滿足 `DismissDead`；σ 時 F 是好邊界而 k 是已知裝置，就滿足 `Holds F`。 -/
theorem horizon {σ σ' : Sys} (h : Reachable σ) (hf : Future σ σ') (k : Node) :
    Sub (σ.R k) σ'.U ∧ DismissDead σ'.U (σ.R k) ∧
      (∀ K F, GoodFrontier σ K F → k ∈ K → Holds F σ'.U (σ.R k)) := by
  have hI := inv_reachable h
  refine ⟨(hI.sub k).trans hf.U_grows, ?_, fun K F hF hk => ?_⟩
  · intro x hx z hz hit
    rcases hf.older.cells z hz with hz | hle
    · exact dismissDead_reachable h k x hx z hz hit
    · have := hI.fresh _ (dots_item ((hI.sub k).2.2 x hx) hit)
      exact absurd hle (by simp only at this; omega)
  · -- σ' 宇宙裡 F 之下的都在 σ 時就有（新號碼都比 F 大），σ 時 k 就握有
    have old : ∀ {d : Dot}, below F d → σ.next d.origin ≤ d.seq → False := fun {d} hb hle => by
      have := hF.2 d.origin; unfold below at hb; omega
    refine ⟨fun e he hb => ?_, fun c hc hb => ?_, fun x hx hb => ?_⟩
    · exact (hF.1 k hk).1 e ((hf.older.lives e he).resolve_right (old hb)) hb
    · have hcU := (hf.older.cells c hc).resolve_right (old hb)
      exact hI.mem_of_copy hcU ((hF.1 k hk).2.1 c hcU hb)
    · exact (hF.1 k hk).2.2 x ((hf.older.dis x hx).resolve_right (old hb)) hb

/-! ## 性質 7b、7c -/

/-- 性質 7b：第 n 台照穩定視界 F 壓實之後，收到任何一台（將來的）狀態，檢視和沒壓實時直接合併相同。
前提：F 在 σ 時是好邊界（每一台已知裝置都握有 F 之下的全部、F 只涵蓋已發出的號碼），收件的第 n 台是已知裝置。
送件的一方不需要是已知裝置，也不需要壓實過。 -/
theorem compact_then_receive {σ σ' : Sys} (h : Reachable σ) (K : List Node) (F : Frontier)
    (hF : GoodFrontier σ K F) (hfut : KFuture K σ σ') (n m : Node) (hn : n ∈ K) :
    SameView (creceive (compact F (σ.st n)) (CState.plain (σ'.st m))).view
      (merge (σ.st n) (σ'.st m)) := by
  have hf := hfut.future
  have h' := hf.reachable h
  have hI := inv_reachable h
  have hI' := inv_reachable h'
  obtain ⟨hA, hDA, hHA⟩ := horizon h hf n
  obtain ⟨hB, -, -⟩ := horizon h' (Future.refl σ') m
  have hH : Holds (hor (compact F (σ.st n)) (CState.plain (σ'.st m))) σ'.U (σ.R n) :=
    (hHA K F hF hn).mono (fun o => Nat.max_le.mpr ⟨Nat.le_refl _, Nat.zero_le _⟩)
  have hR := creceive_represents hI'.wf (floorFree hI') hA hB hH hDA
    (represents_compact h F n).1 (represents_plain h' m)
  have hYU := union_sub hA hB
  have hm : merge (σ.st n) (σ'.st m) ≈ₛ norm (union (σ.R n) (σ'.R m)) :=
    (norm_congr (union_congr (hI.st n) (hI'.st m))).trans
      ((absorb_left hI'.wf hA).trans (absorb hI'.wf hB))
  apply sameView_of
  · exact (life_view hR).trans (life_congr hm).symm
  · exact (life2_view hR).trans (life2_congr hm).symm
  · intro c
    exact (view_cells hR c).trans (((norm_congr hm).trans (norm_norm hI'.wf hYU)).2.1 c).symm

/-- 性質 7c（交換）：兩台各照自己握有的邊界壓實（`F₁`、`F₂` 可以不同，可以在不同時候壓實），之後互相收件，
與順序無關。前提：兩份狀態取自同一段執行（σ' 是兩者共同的將來）；收件的一方在壓實時已握有兩條邊界之下的全部
（兩條邊界在 σ₁、σ₂ 時都是好邊界；好邊界在將來仍是好邊界，`goodFrontier_future`，所以這等於說
兩次壓實都在兩條邊界變好之後）。 -/
theorem creceive_comm {σ₁ σ₂ σ' : Sys} (h₁ : Reachable σ₁) (h₂ : Reachable σ₂)
    (f₁ : Future σ₁ σ') (f₂ : Future σ₂ σ') (K : List Node) (F₁ F₂ : Frontier)
    (g₁₁ : GoodFrontier σ₁ K F₁) (g₁₂ : GoodFrontier σ₁ K F₂)
    (g₂₁ : GoodFrontier σ₂ K F₁) (g₂₂ : GoodFrontier σ₂ K F₂)
    (k₁ k₂ : Node) (hk₁ : k₁ ∈ K) (hk₂ : k₂ ∈ K) :
    CSame (creceive (compact F₁ (σ₁.st k₁)) (compact F₂ (σ₂.st k₂)))
          (creceive (compact F₂ (σ₂.st k₂)) (compact F₁ (σ₁.st k₁))) := by
  have hI' := inv_reachable (f₁.reachable h₁)
  have hfl := floorFree hI'
  obtain ⟨s₁, d₁, H₁⟩ := horizon h₁ f₁ k₁
  obtain ⟨s₂, d₂, H₂⟩ := horizon h₂ f₂ k₂
  obtain ⟨r₁, -⟩ := represents_compact h₁ F₁ k₁
  obtain ⟨r₂, -⟩ := represents_compact h₂ F₂ k₂
  have hH₁ : Holds (fmax F₁ F₂) σ'.U (σ₁.R k₁) := (H₁ K F₁ g₁₁ hk₁).fmax (H₁ K F₂ g₁₂ hk₁)
  have hH₂ : Holds (fmax F₂ F₁) σ'.U (σ₂.R k₂) := (H₂ K F₂ g₂₂ hk₂).fmax (H₂ K F₁ g₂₁ hk₂)
  exact csame_of (union_comm _ _) (fun o => Nat.max_comm _ _)
    (creceive_represents hI'.wf hfl s₁ s₂ hH₁ d₁ r₁ r₂) (creceive_exact s₂ hH₁ r₁ r₂)
    (creceive_represents hI'.wf hfl s₂ s₁ hH₂ d₂ r₂ r₁) (creceive_exact s₁ hH₂ r₂ r₁)

/-- 性質 7c（結合）：三台各照自己握有的邊界壓實。前提同交換，只對**收件**的兩台（k₁ 兩邊都收件、
k₂ 在右邊收件）要求握有相關的邊界；第三台 k₃ 只送件，不需要是已知裝置、也不需要握有任何邊界。 -/
theorem creceive_assoc {σ₁ σ₂ σ₃ σ' : Sys} (h₁ : Reachable σ₁) (h₂ : Reachable σ₂)
    (h₃ : Reachable σ₃) (f₁ : Future σ₁ σ') (f₂ : Future σ₂ σ') (f₃ : Future σ₃ σ')
    (K : List Node) (F₁ F₂ F₃ : Frontier)
    (g₁ : GoodFrontier σ₁ K F₁ ∧ GoodFrontier σ₁ K F₂ ∧ GoodFrontier σ₁ K F₃)
    (g₂ : GoodFrontier σ₂ K F₂ ∧ GoodFrontier σ₂ K F₃)
    (k₁ k₂ k₃ : Node) (hk₁ : k₁ ∈ K) (hk₂ : k₂ ∈ K) :
    CSame (creceive (creceive (compact F₁ (σ₁.st k₁)) (compact F₂ (σ₂.st k₂))) (compact F₃ (σ₃.st k₃)))
          (creceive (compact F₁ (σ₁.st k₁)) (creceive (compact F₂ (σ₂.st k₂)) (compact F₃ (σ₃.st k₃)))) := by
  have hI' := inv_reachable (f₁.reachable h₁)
  have hfl := floorFree hI'
  obtain ⟨s₁, d₁, H₁⟩ := horizon h₁ f₁ k₁
  obtain ⟨s₂, d₂, H₂⟩ := horizon h₂ f₂ k₂
  obtain ⟨s₃, -, -⟩ := horizon h₃ f₃ k₃
  obtain ⟨r₁, -⟩ := represents_compact h₁ F₁ k₁
  obtain ⟨r₂, -⟩ := represents_compact h₂ F₂ k₂
  obtain ⟨r₃, -⟩ := represents_compact h₃ F₃ k₃
  have a₁ := H₁ K F₁ g₁.1 hk₁
  have a₂ := H₁ K F₂ g₁.2.1 hk₁
  have a₃ := H₁ K F₃ g₁.2.2 hk₁
  have b₂ := H₂ K F₂ g₂.1 hk₂
  have b₃ := H₂ K F₃ g₂.2 hk₂
  -- 左邊：(C₁ ⊕ C₂) ⊕ C₃
  have hL₁ : Holds (fmax F₁ F₂) σ'.U (σ₁.R k₁) := a₁.fmax a₂
  have l₁ := creceive_represents (C₁ := compact F₁ (σ₁.st k₁)) (C₂ := compact F₂ (σ₂.st k₂)) hI'.wf hfl s₁ s₂ hL₁ d₁ r₁ r₂
  have hL₂ : Holds (fmax (fmax F₁ F₂) F₃) σ'.U (union (σ₁.R k₁) (σ₂.R k₂)) :=
    (hL₁.fmax a₃).union_left
  have l₂ := creceive_represents
    (C₁ := creceive (compact F₁ (σ₁.st k₁)) (compact F₂ (σ₂.st k₂))) (C₂ := compact F₃ (σ₃.st k₃)) hI'.wf hfl (union_sub s₁ s₂) s₃ hL₂ (d₁.union d₂) l₁ r₃
  have el := creceive_exact
    (C₁ := creceive (compact F₁ (σ₁.st k₁)) (compact F₂ (σ₂.st k₂)))
    (C₂ := compact F₃ (σ₃.st k₃)) s₃ hL₂ l₁ r₃
  -- 右邊：C₁ ⊕ (C₂ ⊕ C₃)
  have hM₁ : Holds (fmax F₂ F₃) σ'.U (σ₂.R k₂) := b₂.fmax b₃
  have m₁ := creceive_represents (C₁ := compact F₂ (σ₂.st k₂)) (C₂ := compact F₃ (σ₃.st k₃)) hI'.wf hfl s₂ s₃ hM₁ d₂ r₂ r₃
  have hM₂ : Holds (fmax F₁ (fmax F₂ F₃)) σ'.U (σ₁.R k₁) := a₁.fmax (a₂.fmax a₃)
  have m₂ := creceive_represents
    (C₁ := compact F₁ (σ₁.st k₁)) (C₂ := creceive (compact F₂ (σ₂.st k₂)) (compact F₃ (σ₃.st k₃))) hI'.wf hfl s₁ (union_sub s₂ s₃) hM₂ d₁ r₁ m₁
  have em := creceive_exact
    (C₁ := compact F₁ (σ₁.st k₁))
    (C₂ := creceive (compact F₂ (σ₂.st k₂)) (compact F₃ (σ₃.st k₃))) (union_sub s₂ s₃) hM₂ r₁ m₁
  exact csame_of (union_assoc _ _ _)
    (fun o => by show max (max (F₁ o) (F₂ o)) (F₃ o) = max (F₁ o) (max (F₂ o) (F₃ o)); omega)
    l₂ el m₂ em

/-- 性質 7c（冪等）：已證。壓實過的狀態收到自己，結果不變。不需要邊界的前提。 -/
theorem creceive_idem {σ : Sys} (h : Reachable σ) (F : Frontier) (k : Node) :
    CSame (creceive (compact F (σ.st k)) (compact F (σ.st k))) (compact F (σ.st k)) := by
  have hI := inv_reachable h
  generalize hC : compact F (σ.st k) = C
  generalize hS : σ.st k = S at hC
  have hSU : Sub S σ.U := hS ▸ hI.st_sub k
  have hnorm : ∀ c ∈ S.cells, ¬ superseded S c ∧ ¬ ended S c ∧ ¬ shadowed S c :=
    fun c hc => hS ▸ hI.st_normal k (hS ▸ hc)
  have hfl : ∀ e ∈ S.lives, e.dot ≠ floorDot := fun e he => floorFree hI e (hSU.1 e he)
  subst hC
  have hhor : ∀ o, hor (compact F S) (compact F S) o = F o := fun o => Nat.max_self _
  have hstab : ∀ e, stableLife (hor (compact F S) (compact F S)) e ↔ stableLife F e := fun e =>
    ⟨stableLife_mono (fun o => Nat.le_of_eq (hhor o)), stableLife_mono (fun o => Nat.le_of_eq (hhor o).symm)⟩
  have hstabD : ∀ x, stableDismiss (hor (compact F S) (compact F S)) x ↔ stableDismiss F x := fun x =>
    ⟨stableDismiss_mono (fun o => Nat.le_of_eq (hhor o)), stableDismiss_mono (fun o => Nat.le_of_eq (hhor o).symm)⟩
  -- 壓實過的一份裡，紀錄都在 S 裡
  have cl : ∀ e ∈ (compact F S).st.lives, e ∈ S.lives ∧ ¬ stableLife F e := fun e he =>
    ⟨(List.mem_filter.mp he).1, of_decide_eq_true (List.mem_filter.mp he).2⟩
  have cd : ∀ x ∈ (compact F S).st.dismissals, x ∈ S.dismissals ∧ ¬ stableDismiss F x := fun x hx =>
    ⟨(List.mem_filter.mp hx).1, of_decide_eq_true (List.mem_filter.mp hx).2⟩
  have muLives : ∀ e ∈ (mu (compact F S) (compact F S)).lives, e.dot ≠ floorDot → e ∈ S.lives :=
    fun e he hne => by
      rcases mu_lives_cases he with rfl | h1 | h1
      · exact absurd rfl hne
      · exact (cl e h1).1
      · exact (cl e h1).1
  have hlife : life (mu (compact F S) (compact F S)) = life S := by
    apply Nat.le_antisymm
    · refine maxLife_le (fun e he => ?_)
      rcases mu_lives_cases he with rfl | h1 | h1
      · show max (life S) (life S) ≤ life S; omega
      · exact le_life (cl e h1).1
      · exact le_life (cl e h1).1
    · have := le_life (floor_mem_mu (C := compact F S) (T := compact F S))
      simp only [recvFloor, compact, Nat.max_self] at this
      exact this
  refine ⟨⟨fun e => ?_, fun c => ?_, fun x => ?_⟩, hlife, hhor⟩
  · rw [creceive_st_lives, List.mem_filter, decide_eq_true_eq, hstab]
    constructor
    · rintro ⟨he, hne, hns⟩
      exact List.mem_filter.mpr ⟨muLives e he hne, decide_eq_true hns⟩
    · intro he
      exact ⟨C_lives_mem_mu he, hfl e (cl e he).1, (cl e he).2⟩
  · rw [creceive_st_cells, mem_norm_cells]
    constructor
    · rintro ⟨hc, -, -⟩
      rcases mu_cells_cases hc with h1 | ⟨h1, _⟩ <;> exact h1
    · intro hc
      have hcS : c ∈ S.cells := hc
      obtain ⟨hns, hne, hsh⟩ := hnorm c hcS
      have hsub : ∀ y ∈ (mu (compact F S) (compact F S)).cells, y ∈ S.cells := fun y hy => by
        rcases mu_cells_cases hy with h1 | ⟨h1, _⟩ <;> exact h1
      have seenS : ∀ e ∈ (mu (compact F S) (compact F S)).lives, ∀ p ∈ e.seen, e ∈ S.lives := by
        intro e he p hes
        rcases mu_lives_cases he with rfl | h1 | h1
        · simp at hes
        · exact (cl e h1).1
        · exact (cl e h1).1
      have disS : ∀ x ∈ (mu (compact F S) (compact F S)).dismissals, x ∈ S.dismissals := by
        intro x hx
        rcases mu_dis_cases hx with h1 | h1
        · exact (cd x h1).1
        · exact (cd x h1).1
      have hl2 : life2 (mu (compact F S) (compact F S)) ≤ life2 S := by
        refine maxLife2_le (fun e he => ?_)
        rcases mu_lives_cases he with rfl | h1 | h1
        · exact Nat.zero_le _
        · exact le_maxLife2 (cl e h1).1
        · exact le_maxLife2 (cl e h1).1
      refine ⟨C_cells_mem_mu hc, fun hs => hns (superseded_mono hsub hs), ?_,
        fun hs => hsh (shadowed_mono hsub hs)⟩
      rintro (⟨hd, hw⟩ | ⟨hd, hw⟩)
      · apply hne
        refine Or.inl ⟨by unfold dead at hd ⊢; rw [← hlife]; exact hd, ?_⟩
        rcases hw with ⟨e, he, hel, hes⟩ | ⟨x, hx, hxi⟩
        · exact Or.inl ⟨e, seenS e he _ hes, hel, hes⟩
        · exact Or.inr ⟨x, disS x hx, hxi⟩
      · apply hne
        refine Or.inr ⟨⟨hd.1, Nat.le_trans hd.2 hl2⟩, ?_⟩
        rcases hw with ⟨e, he, hel, hes⟩ | ⟨x, hx, hxi⟩
        · exact Or.inl ⟨e, seenS e he _ hes, hel, hes⟩
        · exact Or.inr ⟨x, disS x hx, hxi⟩
  · rw [creceive_st_dis, List.mem_filter, decide_eq_true_eq, hstabD]
    constructor
    · rintro ⟨hx, hns⟩
      rcases mu_dis_cases hx with h1 | h1 <;> exact h1
    · intro hx
      exact ⟨C_dis_mem_mu hx, (cd x hx).2⟩

end Onden
