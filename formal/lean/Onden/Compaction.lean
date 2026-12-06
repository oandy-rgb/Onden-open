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

/-- 從 `T` 拿掉每一個 `Dot ≤ F`、而 `S` 裡沒有的元素。 -/
def drop (F : Frontier) (S T : State) : State :=
  ⟨T.lives.filter (fun e => decide (¬ (below F e.dot ∧ e ∉ S.lives))),
   T.cells.filter (fun c => decide (¬ (below F c.dot ∧ c ∉ S.cells))),
   T.dismissals.filter (fun x => decide (¬ (below F x.dot ∧ x ∉ S.dismissals)))⟩

/-- 收件函式。 -/
def receive (F : Frontier) (S T : State) : State := merge S (drop F S T)

/-- `F` 對第 n 台穩定：宇宙裡每一個 `Dot ≤ F` 的元素，第 n 台都收到過。 -/
def StableFor (σ : Sys) (F : Frontier) (n : Node) : Prop :=
  (∀ e ∈ σ.U.lives, below F e.dot → e ∈ (σ.R n).lives) ∧
  (∀ c ∈ σ.U.cells, below F c.dot → c ∈ (σ.R n).cells) ∧
  (∀ x ∈ σ.U.dismissals, below F x.dot → x ∈ (σ.R n).dismissals)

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
  have hn := norm_congr h
  have hdead : ∀ g, dead S g ↔ dead T g := fun g => by unfold dead; rw [hl]
  refine ⟨by unfold existsNow; rw [hl], by unfold currentGen; rw [hl], fun u c => ?_, fun c => ?_,
    fun c => ?_⟩
  · simp only [heads, currentGen, List.mem_filter, hl, hn.2.1 c]
  · simp only [rescue, List.mem_filter, hn.2.1 c, decide_eq_true_eq, hdead]
  · simp only [pending, currentGen, List.mem_filter, hl, hn.2.1 c]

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
        · exact Or.inl (hF.2.1 c (hT.2.1 c h) hb)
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

/-- 一次刪除或建立穩定了：自己的號碼與看過的號碼都 ≤ F。 -/
def stableLife (F : Frontier) (e : LifeEvent) : Prop := below F e.dot ∧ ∀ d ∈ e.seen, below F d
instance (F : Frontier) (e : LifeEvent) : Decidable (stableLife F e) := by
  unfold stableLife; infer_instance

/-- 一次按掉穩定了：以它自己的號碼判斷（第 2.12 節），按掉的格也都 ≤ F。 -/
def stableDismiss (F : Frontier) (x : DismissEvent) : Prop :=
  below F x.dot ∧ ∀ p ∈ x.items, below F p.1
instance (F : Frontier) (x : DismissEvent) : Decidable (stableDismiss F x) := by
  unfold stableDismiss; infer_instance

/-- 壓實過的狀態：一份狀態，加上永遠不丟的代數。 -/
structure CState where
  st : State
  keptLife : Nat

/-- 留下的代數在檢視裡的樣子：一個號碼沒有意義（`seq = 0`，真的寫入從 1 起）的紀錄。 -/
def floorDot : Dot := ⟨"", 0⟩

def withFloor (S : State) (l : Nat) : State := { S with lives := ⟨floorDot, l, []⟩ :: S.lives }

/-- 給檢視用的狀態。 -/
def CState.view (C : CState) : State := withFloor C.st C.keptLife

/-- 第 2.12 節：丟掉穩定的刪除與建立紀錄、穩定的按掉；格子不動；代數留著。 -/
def compact (F : Frontier) (S : State) : CState :=
  ⟨{ S with lives := S.lives.filter (fun e => decide (¬ stableLife F e)),
            dismissals := S.dismissals.filter (fun x => decide (¬ stableDismiss F x)) }, life S⟩

/-- 壓實過的狀態之間收件：`receive`，兩邊的代數取最大值。 -/
def creceive (F : Frontier) (C T : CState) : CState :=
  let l := max C.keptLife T.keptLife
  let M := receive F (withFloor C.st l) T.st
  ⟨{ M with lives := M.lives.filter (fun e => decide (e.dot ≠ floorDot)) }, l⟩

/-- 壓實過的狀態「相同」：狀態元素相同、留下的代數相同。 -/
def CSame (C D : CState) : Prop := C.st ≈ₛ D.st ∧ C.keptLife = D.keptLife

/-! ## 性質 7b、7c：只寫出精確的寫法，證明還沒有（`sorry`，原因見 README） -/

/-- 只在已知裝置之間發生的一步（被移除的裝置送來的一律拒收，所以不在這裡）。 -/
inductive KStep (K : List Node) : Sys → Sys → Prop
  | create (σ : Sys) (n : Node) (fields : List (UnitName × Val)) : n ∈ K →
      ¬ alive (life (σ.st n)) → (fields.map Prod.fst).Nodup →
      KStep K σ (σ.localOp n (createN (σ.st n) (σ.newDot n) fields))
  | write (σ : Sys) (n : Node) (u : UnitName) (v : Val) : n ∈ K →
      alive (life (σ.st n)) → KStep K σ (σ.localOp n (writeN (σ.st n) (σ.newDot n) u v))
  | purge (σ : Sys) (n : Node) : n ∈ K →
      alive (life (σ.st n)) → KStep K σ (σ.localOp n (purgeN (σ.st n) (σ.newDot n)))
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

/-- 性質 7b：第 n 台照 F 壓實之後，和任何已知裝置將來的狀態收件，檢視和沒壓實時相同。 -/
theorem compact_then_receive {σ σ' : Sys} (h : Reachable σ) (K : List Node) (F : Frontier)
    (hF : GoodFrontier σ K F) (hfut : KFuture K σ σ') (n m : Node) (hn : n ∈ K) (hm : m ∈ K) :
    SameView (creceive F (compact F (σ.st n)) ⟨σ'.st m, 0⟩).view (merge (σ.st n) (σ'.st m)) := by
  sorry

/-- 性質 7c（交換）：壓實過的狀態之間用 `receive` 收件，與順序無關。 -/
theorem creceive_comm {σ σ₁ σ₂ : Sys} (h : Reachable σ) (K : List Node) (F : Frontier)
    (hF : GoodFrontier σ K F) (h₁ : KFuture K σ σ₁) (h₂ : KFuture K σ σ₂)
    (k₁ k₂ : Node) (hk₁ : k₁ ∈ K) (hk₂ : k₂ ∈ K) :
    CSame (creceive F (compact F (σ₁.st k₁)) (compact F (σ₂.st k₂)))
          (creceive F (compact F (σ₂.st k₂)) (compact F (σ₁.st k₁))) := by
  sorry

/-- 性質 7c（結合）。 -/
theorem creceive_assoc {σ σ₁ σ₂ σ₃ : Sys} (h : Reachable σ) (K : List Node) (F : Frontier)
    (hF : GoodFrontier σ K F) (h₁ : KFuture K σ σ₁) (h₂ : KFuture K σ σ₂) (h₃ : KFuture K σ σ₃)
    (k₁ k₂ k₃ : Node) (hk₁ : k₁ ∈ K) (hk₂ : k₂ ∈ K) (hk₃ : k₃ ∈ K) :
    CSame (creceive F (creceive F (compact F (σ₁.st k₁)) (compact F (σ₂.st k₂))) (compact F (σ₃.st k₃)))
          (creceive F (compact F (σ₁.st k₁)) (creceive F (compact F (σ₂.st k₂)) (compact F (σ₃.st k₃)))) := by
  sorry

/-- 性質 7c（冪等）：已證。壓實過的狀態收到自己，結果不變。 -/
theorem creceive_idem {σ : Sys} (h : Reachable σ) (F : Frontier) (k : Node) :
    CSame (creceive F (compact F (σ.st k)) (compact F (σ.st k))) (compact F (σ.st k)) := by
  have hI := inv_reachable h
  -- 記號
  generalize hS : σ.st k = S at *
  have hSU : Sub S σ.U := hS ▸ hI.st_sub k
  have hnorm : ∀ c ∈ S.cells, ¬ superseded S c ∧ ¬ ended S c := fun c hc => hS ▸ hI.st_normal k (hS ▸ hc)
  have hpos : ∀ e ∈ S.lives, e.dot ≠ floorDot := fun e he hd => by
    have := hI.pos e.dot (Or.inl ⟨e, hSU.1 e he, Or.inl rfl⟩)
    rw [hd] at this; simp [floorDot] at this
  refine ⟨⟨fun e => ?_, fun c => ?_, fun x => ?_⟩, Nat.max_self _⟩
  · simp only [creceive, compact, receive, merge, withFloor, norm_lives, union_lives, drop,
      List.mem_filter, List.mem_append, List.mem_cons, decide_eq_true_eq]
    constructor
    · rintro ⟨(rfl | h1) | ⟨h1, _⟩, hd⟩
      · exact absurd rfl hd
      · exact h1
      · exact h1
    · intro h1; exact ⟨Or.inl (Or.inr h1), hpos e h1.1⟩
  · simp only [creceive, compact, receive, merge]
    rw [mem_norm_cells]
    simp only [withFloor, union_cells, drop, List.mem_append, List.mem_filter, decide_eq_true_eq]
    constructor
    · rintro ⟨h1 | ⟨h1, _⟩, _⟩ <;> exact h1
    · intro hc
      obtain ⟨hns, hne⟩ := hnorm c hc
      refine ⟨Or.inl hc, fun ⟨c', hc', hc''⟩ => hns ⟨c', ?_, hc''⟩, fun ⟨hd, hw⟩ => hne ⟨?_, ?_⟩⟩
      · simp only [union_cells, List.mem_append, List.mem_filter] at hc'
        rcases hc' with h1 | ⟨h1, _⟩ <;> exact h1
      · -- 代數沒有變大：留下的代數就是 life S
        refine Nat.le_trans hd (maxLife_le fun e he => ?_)
        simp only [union_lives, List.mem_append, List.mem_cons, List.mem_filter] at he
        rcases he with (rfl | ⟨he, _⟩) | ⟨⟨he, _⟩, _⟩
        · simp
        · exact le_life he
        · exact le_life he
      · rcases hw with ⟨e, he, hel, hes⟩ | ⟨x, hx, hxi⟩
        · left
          simp only [union_lives, List.mem_append, List.mem_cons, List.mem_filter] at he
          rcases he with (rfl | ⟨he, _⟩) | ⟨⟨he, _⟩, _⟩
          · simp at hes
          · exact ⟨e, he, hel, hes⟩
          · exact ⟨e, he, hel, hes⟩
        · right
          simp only [union_dismissals, List.mem_append, List.mem_filter] at hx
          rcases hx with ⟨hx, _⟩ | ⟨⟨hx, _⟩, _⟩ <;> exact ⟨x, hx, hxi⟩
  · simp only [creceive, compact, receive, merge, withFloor, norm_dismissals, union_dismissals, drop,
      List.mem_append, List.mem_filter, decide_eq_true_eq]
    constructor
    · rintro (h1 | ⟨h1, _⟩) <;> exact h1
    · intro h1; exact Or.inl h1

end Onden
