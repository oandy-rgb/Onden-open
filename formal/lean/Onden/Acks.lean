/-
確認（`acked`）與穩定邊界 `F`：把 `Compaction.lean` 的前提 `GoodFrontier` 從「每一台只用自己收到過的東西算出的確認」推出來
（提案第 2.8 節「收齊才算」、第 2.12 節第 2 點；README「確認與邊界」）。

* `acked S o`：只讀這一台**收到過的**元素（`σ.R n`，含收到之後被 `norm` 結束、取代而不在狀態裡的，提案第 2.8 節
  「被 `norm` 丟掉的也算握有」），來源 `o` 從第 1 號起**連續收齊**（`complete`，`Partial.lean`）到第幾號。
* 中心記下每一台已知裝置報過的確認（可能過時），`F o` 是它們的最小值（`ackFrontier`）。
* 證明：確認只會變大、不超過真的收齊的（部分送達、亂序也成立）；過時但曾經為真的報告取最小值是好邊界（`ackFrontier_good`）；
  接上 7b、7c（`acks_compact_then_receive`、`acks_creceive_comm`）。
* 「這一台有沒有這一格」按身分認（`HasCopy`：去掉值之後相同的任何一份副本，有值的或沒有值的都算）：`acked` 的 `complete` 數的是元素
  （`Elem.In` 對格子也是看副本），`StableFor`、`drop` 同一個寫法；實作認元素也是按（表、列、單位、來源、序號）（`unit.ts` 的 `cellKey`），
  所以 `stableFor_of_acked` 在有 `kept` 步（只收到沒有值的副本）的系統上也成立；按含值的內容比的 `drop` 會丟掉後到的有值那份
  （`drop_by_bare_keeps_value`）。
* 反例：確認改成「收到過的最大號碼、收到一個號碼的任一份就算」時，走得到的狀態上 `F` 不是好邊界，壓實之後收件讓筆記不見
  （`unsafe_ack_breaks_compaction`）。

已知裝置 `K` 的前提見 `goodFrontier_join`、`goodFrontier_sub` 與 README。
-/
import Onden.Compaction
import Onden.Partial

namespace Onden

/-! ## 收齊是單調的 -/

/-- 收到的只會變多，收齊了就一直收齊（不需要任何不變條件）。 -/
theorem complete_mono {S T : State} (h : Sub S T) {d : Dot} : complete S d → complete T d := by
  rintro ⟨x, hx, hle⟩
  refine ⟨x, elemsAt_mono h hx, Nat.le_trans hle ?_⟩
  exact length_le_of_nodup_subset (nodup_uniq _)
    (fun a ha => mem_uniq.mpr (elemsAt_mono h (mem_uniq.mp ha)))

/-- 宇宙裡的元素，它的號碼出現在宇宙裡。 -/
theorem elem_dotsOf {S : State} {y : Elem} (h : y.In S) : dotsOf S y.dot := by
  cases y with
  | life e => exact Or.inl ⟨e, h, Or.inl rfl⟩
  | cell b => obtain ⟨c, hc, rfl⟩ := h; exact dots_cell (c := c) hc
  | dis x => exact Or.inr (Or.inr ⟨x, h, Or.inl rfl⟩)

/-! ## 一台的確認 -/

/-- 號碼清單裡來源 `o` 的最大序號（沒有就是 0）。 -/
def topOf (o : Node) : List Dot → Nat
  | [] => 0
  | d :: ds => if d.origin = o then max d.seq (topOf o ds) else topOf o ds

theorem le_topOf {o : Node} : ∀ {l : List Dot} {d : Dot}, d ∈ l → d.origin = o → d.seq ≤ topOf o l
  | [], _, h, _ => by simp at h
  | x :: l, d, h, ho => by
    simp only [topOf]
    rcases List.mem_cons.mp h with hx | h
    · subst hx; rw [if_pos ho]; exact Nat.le_max_left _ _
    · split
      · exact Nat.le_trans (le_topOf h ho) (Nat.le_max_right _ _)
      · exact le_topOf h ho

/-- 一份狀態裡每一個元素自己的號碼。 -/
def dotList (S : State) : List Dot :=
  S.lives.map (·.dot) ++ S.cells.map (·.dot) ++ S.dismissals.map (·.dot)

/-- `S` 裡來源 `o` 收到過的最大號碼（**收到一個號碼的任一份就算**；只給反例的不安全確認與 `acked` 的掃描上限用）。 -/
def topSeq (S : State) (o : Node) : Nat := topOf o (dotList S)

theorem elem_mem_dotList {S : State} {y : Elem} (h : y.In S) : y.dot ∈ dotList S := by
  unfold dotList
  cases y with
  | life e => exact List.mem_append.mpr (Or.inl (List.mem_append.mpr (Or.inl (List.mem_map.mpr ⟨e, h, rfl⟩))))
  | cell b =>
    obtain ⟨c, hc, rfl⟩ := h
    exact List.mem_append.mpr (Or.inl (List.mem_append.mpr (Or.inr (List.mem_map.mpr ⟨c, hc, rfl⟩))))
  | dis x => exact List.mem_append.mpr (Or.inr (List.mem_map.mpr ⟨x, h, rfl⟩))

/-- 收齊的號碼收到過至少一個元素，所以不超過收到過的最大號碼。 -/
theorem complete_le_top {S : State} {d : Dot} (h : complete S d) : d.seq ≤ topSeq S d.origin := by
  obtain ⟨x, hx, -⟩ := h
  have ⟨hxd, hxS⟩ := mem_elemsAt.mp hx
  have := le_topOf (o := d.origin) (elem_mem_dotList hxS) (by rw [hxd])
  rw [hxd] at this
  exact this

/-- `p 1, p 2, …, p k` 都成立的最大 `k`，只看到 `b` 為止。 -/
def prefixLen (p : Nat → Bool) : Nat → Nat
  | 0 => 0
  | b + 1 => if prefixLen p b = b ∧ p (b + 1) = true then b + 1 else prefixLen p b

theorem prefixLen_le (p : Nat → Bool) : ∀ b, prefixLen p b ≤ b
  | 0 => by simp [prefixLen]
  | b + 1 => by
    have ih := prefixLen_le p b
    simp only [prefixLen]
    split <;> omega

theorem prefixLen_le_succ (p : Nat → Bool) (b : Nat) : prefixLen p b ≤ prefixLen p (b + 1) := by
  have := prefixLen_le p b
  simp only [prefixLen]
  split <;> omega

theorem prefixLen_spec (p : Nat → Bool) : ∀ b i, 1 ≤ i → i ≤ prefixLen p b → p i = true
  | 0, i, h1, h2 => by simp only [prefixLen] at h2; omega
  | b + 1, i, h1, h2 => by
    simp only [prefixLen] at h2
    split at h2
    · next hc =>
      obtain ⟨hc1, hc2⟩ := hc
      rcases Nat.lt_or_ge i (b + 1) with hi | hi
      · exact prefixLen_spec p b i h1 (by omega)
      · have : i = b + 1 := by omega
        rw [this]; exact hc2
    · exact prefixLen_spec p b i h1 h2

theorem le_prefixLen (p : Nat → Bool) :
    ∀ b k, (∀ i, 1 ≤ i → i ≤ k → p i = true) → k ≤ b → k ≤ prefixLen p b
  | 0, k, _, hk => by simp only [prefixLen]; omega
  | b + 1, k, hp, hk => by
    rcases Nat.lt_or_ge k (b + 1) with hlt | hge
    · exact Nat.le_trans (le_prefixLen p b k hp (by omega)) (prefixLen_le_succ p b)
    · have hb : b ≤ prefixLen p b :=
        le_prefixLen p b b (fun i h1 h2 => hp i h1 (by omega)) (Nat.le_refl b)
      have hb' := prefixLen_le p b
      have hpb : p (b + 1) = true := hp (b + 1) (by omega) hge
      have hc : prefixLen p b = b ∧ p (b + 1) = true := ⟨by omega, hpb⟩
      simp only [prefixLen]
      rw [if_pos hc]
      exact hk

/-- 第 n 台對來源 `o` 的確認：從第 1 號起**連續收齊**到第幾號。只讀 `S`（這一台收到過的元素與它們帶的 `parts`）。
掃描到收到過的最大號碼為止（更大的號碼一個元素都沒收到，不可能收齊）。 -/
def acked (S : State) (o : Node) : Nat :=
  prefixLen (fun i => decide (complete S ⟨o, i⟩)) (topSeq S o)

/-- 確認之下的每一個號碼都收齊了。 -/
theorem acked_complete {S : State} {o : Node} {i : Nat} (h1 : 1 ≤ i) (h2 : i ≤ acked S o) :
    complete S ⟨o, i⟩ :=
  of_decide_eq_true (prefixLen_spec (fun i => decide (complete S ⟨o, i⟩)) (topSeq S o) i h1 h2)

/-- 1 到 k 都收齊，確認就至少是 k。 -/
theorem le_acked {S : State} {o : Node} {k : Nat} (h : ∀ i, 1 ≤ i → i ≤ k → complete S ⟨o, i⟩) :
    k ≤ acked S o := by
  rcases Nat.eq_zero_or_pos k with hk | hk
  · rw [hk]; exact Nat.zero_le _
  · exact le_prefixLen (fun i => decide (complete S ⟨o, i⟩)) (topSeq S o) k
      (fun i h1 h2 => decide_eq_true (h i h1 h2)) (complete_le_top (h k (by omega) (Nat.le_refl k)))

/-- 確認是**最大的**那個 k：下一個號碼沒收齊。 -/
theorem acked_max (S : State) (o : Node) : ¬ complete S ⟨o, acked S o + 1⟩ := fun h => by
  have := le_acked (S := S) (o := o) (k := acked S o + 1) (fun i h1 h2 => by
    rcases Nat.lt_or_ge i (acked S o + 1) with hl | hg
    · exact acked_complete h1 (by omega)
    · have : i = acked S o + 1 := by omega
      rw [this]; exact h)
  omega

/-- 收到的只會變多，確認只會變大。 -/
theorem acked_mono {S T : State} (h : Sub S T) (o : Node) : acked S o ≤ acked T o :=
  le_acked (fun _ h1 h2 => complete_mono h (acked_complete h1 h2))

/-! ## 在部分送達的系統裡（`PStep`：任意子集合、任何先後、重送） -/

/-- (1a) 任何一步（含只收到一部分、亂序）之後，每一台對每一個來源的確認不會變小。 -/
theorem acked_pstep {σ σ' : Sys} (h : PStep σ σ') (n o : Node) : acked (σ.R n) o ≤ acked (σ'.R n) o :=
  acked_mono ((pstep_grows h).2 n) o

theorem acked_pfuture {σ σ' : Sys} (h : PFuture σ σ') (n o : Node) :
    acked (σ.R n) o ≤ acked (σ'.R n) o :=
  acked_mono (h.grows n) o

/-- (1b) 確認不超過真的收齊的：確認之下的每一個號碼，那個號碼在任何地方寫過的每一個元素，這一台都收到了
（`complete_iff`：只用收件端資料的「收齊」＝真的都收到了）。 -/
theorem acked_received {σ : Sys} (h : PReachable σ) (n o : Node) {i : Nat} (h1 : 1 ≤ i)
    (h2 : i ≤ acked (σ.R n) o) : ∀ y ∈ elemsAt σ.U ⟨o, i⟩, y ∈ elemsAt (σ.R n) ⟨o, i⟩ :=
  ((complete_iff h n ⟨o, i⟩).mp (acked_complete h1 h2)).2

/-- (1c) 確認只涵蓋已經發出的號碼。 -/
theorem acked_lt_next {σ : Sys} (h : PReachable σ) (n o : Node) : acked (σ.R n) o < σ.next o := by
  have hI := partial_inv_reachable h
  rcases Nat.eq_zero_or_pos (acked (σ.R n) o) with h0 | hpos
  · rw [h0]; have := hI.nextPos o; omega
  · obtain ⟨x, hx, -⟩ :=
      acked_complete (S := σ.R n) (o := o) (i := acked (σ.R n) o) (by omega) (Nat.le_refl _)
    have ⟨hxd, hxS⟩ := mem_elemsAt.mp (elemsAt_mono (hI.sub n) hx)
    have := hI.fresh _ (elem_dotsOf hxS)
    rw [hxd] at this
    exact this

/-- 任何不超過第 n 台確認的邊界，對第 n 台穩定（宇宙裡每一個號碼 `≤ F` 的元素，第 n 台都收到過）。 -/
theorem stableFor_of_acked {σ : Sys} (h : PReachable σ) (n : Node) {F : Frontier}
    (hF : ∀ o, F o ≤ acked (σ.R n) o) : StableFor σ F n := by
  have hI := partial_inv_reachable h
  have key : ∀ y : Elem, y.In σ.U → below F y.dot → y.In (σ.R n) := by
    intro y hy hb
    have h1 : 1 ≤ y.dot.seq := hI.pos _ (elem_dotsOf hy)
    have h2 : y.dot.seq ≤ acked (σ.R n) y.dot.origin := Nat.le_trans hb (hF _)
    exact (mem_elemsAt.mp (acked_received h n y.dot.origin h1 h2 y (mem_elemsAt.mpr ⟨rfl, hy⟩))).2
  exact ⟨fun e he hb => key (.life e) he hb, fun c hc hb => key (.cell c.bare) ⟨c, hc, rfl⟩ hb,
    fun x hx hb => key (.dis x) hx hb⟩

/-- 一台自己的確認就是對它自己穩定的邊界。 -/
theorem acked_stableFor {σ : Sys} (h : PReachable σ) (n : Node) :
    StableFor σ (fun o => acked (σ.R n) o) n :=
  stableFor_of_acked h n (fun _ => Nat.le_refl _)

/-! ## 中心算的邊界：已知裝置報過的確認取最小值 -/

def minFrom (f : Node → Nat) (init : Nat) : List Node → Nat
  | [] => init
  | j :: ks => min (f j) (minFrom f init ks)

theorem minFrom_le_init (f : Node → Nat) (init : Nat) : ∀ ks, minFrom f init ks ≤ init
  | [] => Nat.le_refl _
  | _ :: ks => by
    simp only [minFrom]
    exact Nat.le_trans (Nat.min_le_right _ _) (minFrom_le_init f init ks)

theorem minFrom_le (f : Node → Nat) (init : Nat) : ∀ {ks : List Node} {j : Node}, j ∈ ks → minFrom f init ks ≤ f j
  | [], _, h => by simp at h
  | x :: ks, j, h => by
    simp only [minFrom]
    rcases List.mem_cons.mp h with hx | h
    · rw [hx]; exact Nat.min_le_left _ _
    · exact Nat.le_trans (Nat.min_le_right _ _) (minFrom_le f init h)

/-- 對已知裝置取最小值（沒有已知裝置時是 0）。 -/
def minOver (f : Node → Nat) : List Node → Nat
  | [] => 0
  | k :: ks => minFrom f (f k) ks

theorem minOver_le (f : Node → Nat) {K : List Node} {k : Node} (h : k ∈ K) : minOver f K ≤ f k := by
  cases K with
  | nil => simp at h
  | cons x ks =>
    show minFrom f (f x) ks ≤ f k
    rcases List.mem_cons.mp h with hx | h
    · rw [hx]; exact minFrom_le_init f (f x) ks
    · exact minFrom_le f (f x) h

/-- 中心記著的報告：`rep k o` 是第 k 台最近一次報的、對來源 `o` 的確認（可能已經過時）。
邊界是已知裝置的報告逐來源取最小值。 -/
def ackFrontier (K : List Node) (rep : Node → Node → Nat) : Frontier :=
  fun o => minOver (fun k => rep k o) K

/-- 報告「曾經為真」：在 σ 之前（或就是 σ）的某一刻 σ₀，第 k 台的確認至少是 `r`。
過時是允許的（σ₀ 可以早很多）；不允許的是報得比它那時真的收齊的還多。σ₀ 不必是走得到的狀態本身以外的任何東西。 -/
def TrueReport (σ : Sys) (k o : Node) (r : Nat) : Prop :=
  ∃ σ₀, PFuture σ₀ σ ∧ r ≤ acked (σ₀.R k) o

/-- (2) **確認推出好邊界**：每一台已知裝置的報告都曾經為真（可以過時），取最小值得到的 `F` 在 σ 時是好邊界。
部分送達下成立（`PReachable`）。 -/
theorem ackFrontier_good {σ : Sys} (h : PReachable σ) (K : List Node) (rep : Node → Node → Nat)
    (hrep : ∀ k ∈ K, ∀ o, TrueReport σ k o (rep k o)) : GoodFrontier σ K (ackFrontier K rep) := by
  have hI := partial_inv_reachable h
  have hle : ∀ k ∈ K, ∀ o, ackFrontier K rep o ≤ acked (σ.R k) o := fun k hk o => by
    obtain ⟨σ₀, hf, hr⟩ := hrep k hk o
    exact Nat.le_trans (minOver_le (fun k => rep k o) hk) (Nat.le_trans hr (acked_pfuture hf k o))
  refine ⟨fun k hk => stableFor_of_acked h k (hle k hk), fun o => ?_⟩
  cases K with
  | nil => show 0 < σ.next o; have := hI.nextPos o; omega
  | cons k ks =>
    exact Nat.lt_of_le_of_lt (hle k (List.mem_cons.mpr (Or.inl rfl)) o) (acked_lt_next h k o)

/-! ## 已知裝置 `K` 的變動 -/

/-- 移除裝置：好邊界對更少的已知裝置仍是好邊界。被移除的裝置之後送來的一律拒收（`KStep` 沒有它的步），
所以 `KFuture` 對新的 `K` 成立是實作的義務（提案第 2.12 節第 2 點、第 2.8 節第 3 段的競態）。 -/
theorem goodFrontier_sub {σ : Sys} {K K' : List Node} {F : Frontier} (hF : GoodFrontier σ K F)
    (hK : ∀ k ∈ K', k ∈ K) : GoodFrontier σ K' F :=
  ⟨fun k hk => hF.1 k (hK k hk), hF.2⟩

/-- 加入裝置：新的一台 j 先收到某一台已知裝置 k 的整份（快照），之後才算已知裝置。這時舊的邊界對加上 j 的 `K` 仍是好邊界，
已經照它壓實過的狀態不受影響。沒有快照就加入（j 什麼都沒收到）時，`F` 之下有東西就不是好邊界。 -/
theorem goodFrontier_join {σ : Sys} {K : List Node} {F : Frontier} (hF : GoodFrontier σ K F)
    {k : Node} (hk : k ∈ K) (j : Node) : GoodFrontier (σ.deliver j k) (j :: K) F := by
  have up : ∀ a b, StableFor σ F a → Sub (σ.R a) ((σ.deliver j k).R b) →
      StableFor (σ.deliver j k) F b :=
    fun a b hs hR => ⟨fun e he hb => hR.1 e (hs.1 e he hb), fun c hc hb => HasCopy.mono hR (hs.2.1 c hc hb),
      fun x hx hb => hR.2.2 x (hs.2.2 x hx hb)⟩
  have hsub : Sub (σ.R k) ((σ.deliver j k).R j) := by
    simp only [Sys.deliver, upd_same]; exact sub_union_right _ _
  refine ⟨fun k' hk' => ?_, hF.2⟩
  rcases List.mem_cons.mp hk' with hj | hk'
  · rw [hj]; exact up k j (hF.1 k hk) hsub
  · exact up k' k' (hF.1 k' hk') (deliver_R_grows σ j k k')

/-! ## 接上性質 7：確認 ⇒ 好邊界 ⇒ 壓實不改變結果 -/

theorem Future.pfuture {σ σ' : Sys} (h : Future σ σ') : PFuture σ σ' := by
  induction h with
  | refl => exact PFuture.refl _
  | step _ hs ih => exact PFuture.step ih (PStep.step hs)

/-- 7b 的端到端版：第 n 台（已知裝置）照中心由確認算出的邊界壓實，之後收到任何一台將來的狀態，檢視和沒壓實時直接合併相同。
前提只剩：每一台已知裝置的報告都曾經為真（`TrueReport`，可以過時）、之後的步都在已知裝置之間（`KFuture`）。
壓實的定理本身只在整份送達下證（`compact_then_receive`），所以這裡是 `Reachable`。 -/
theorem acks_compact_then_receive {σ σ' : Sys} (h : Reachable σ) (K : List Node) (rep : Node → Node → Nat)
    (hrep : ∀ k ∈ K, ∀ o, TrueReport σ k o (rep k o)) (hfut : KFuture K σ σ') (n m : Node) (hn : n ∈ K) :
    SameView (creceive (compact (ackFrontier K rep) (σ.st n)) (CState.plain (σ'.st m))).view
      (merge (σ.st n) (σ'.st m)) :=
  compact_then_receive h K _ (ackFrontier_good (reachable_preachable h) K rep hrep) hfut n m hn

/-- 7c（交換）的端到端版：中心在 σ₀ 時由（可以過時的）報告算出兩條邊界，兩台之後各自在不同時候照其中一條壓實，
再互相收件，與順序無關。 -/
theorem acks_creceive_comm {σ₀ σ₁ σ₂ σ' : Sys} (h₀ : Reachable σ₀) (f₀₁ : Future σ₀ σ₁) (f₀₂ : Future σ₀ σ₂)
    (f₁ : Future σ₁ σ') (f₂ : Future σ₂ σ') (K : List Node) (rep₁ rep₂ : Node → Node → Nat)
    (hr₁ : ∀ k ∈ K, ∀ o, TrueReport σ₀ k o (rep₁ k o)) (hr₂ : ∀ k ∈ K, ∀ o, TrueReport σ₀ k o (rep₂ k o))
    (k₁ k₂ : Node) (hk₁ : k₁ ∈ K) (hk₂ : k₂ ∈ K) :
    CSame (creceive (compact (ackFrontier K rep₁) (σ₁.st k₁)) (compact (ackFrontier K rep₂) (σ₂.st k₂)))
          (creceive (compact (ackFrontier K rep₂) (σ₂.st k₂)) (compact (ackFrontier K rep₁) (σ₁.st k₁))) := by
  have g₁ := ackFrontier_good (reachable_preachable h₀) K rep₁ hr₁
  have g₂ := ackFrontier_good (reachable_preachable h₀) K rep₂ hr₂
  exact creceive_comm (f₀₁.reachable h₀) (f₀₂.reachable h₀) f₁ f₂ K _ _
    (goodFrontier_future g₁ f₀₁) (goodFrontier_future g₂ f₀₁)
    (goodFrontier_future g₁ f₀₂) (goodFrontier_future g₂ f₀₂) k₁ k₂ hk₁ hk₂

/-! ## 反例：收到任一份就算的確認 -/

/-- 不安全的確認：來源 `o` 收到過的最大號碼，收到一個號碼的任一份就算（不看 `parts`、不看中間有沒有缺號）。 -/
def ackedUnsafe (S : State) (o : Node) : Nat := topSeq S o

namespace UnsafeAck

/-- 中心照不安全的確認算的邊界（每一台都報當下的值，沒有過時）。 -/
def K : List Node := ["a", "b"]
def F : Frontier := ackFrontier K (fun k o => ackedUnsafe (PendingExample.σ2.R k) o)
/-- a:1 的建立本身（b 沒收到）。 -/
def theLife : LifeEvent := ⟨⟨"a", 1⟩, 1, 0, [], 2⟩

end UnsafeAck

open PendingExample UnsafeAck in
/-- (3) 反例：a 建立一則筆記（a:1，兩個元素：建立本身與標題那一格），b 只收到標題那一格（`PStep.part`，走得到）。
照不安全的確認，b 報 a 到第 1 號，`F a = 1`；但 b 沒有建立本身，所以 `F` 不是好邊界。b 照它壓實之後收 a 的狀態，
`drop` 把建立當成「大家都有、這裡沒有＝已支配」丟掉：b 看不到這則筆記，而沒壓實直接合併時看得到。
照收齊才算的確認，b 對 a 是 0（`acked`），`F a = 0`，`ackFrontier_good` 適用。 -/
theorem unsafe_ack_breaks_compaction :
    PReachable σ2 ∧ ackedUnsafe (σ2.R "b") "a" = 1 ∧ acked (σ2.R "b") "a" = 0 ∧ F "a" = 1 ∧
      ¬ GoodFrontier σ2 K F ∧
      ¬ SameView (creceive (compact F (σ2.st "b")) (CState.plain (σ2.st "a"))).view
          (merge (σ2.st "b") (σ2.st "a")) := by
  refine ⟨reach2, by decide, by decide, by decide, fun hg => ?_, fun hv => ?_⟩
  · have hin : theLife ∈ σ2.U.lives := by decide
    have hb : below F theLife.dot := by decide
    have := (hg.1 "b" (by decide)).1 theLife hin hb
    exact absurd this (by decide)
  · exact absurd hv.1 (by decide)


/-! ## 為什麼「這一台有沒有這一格」按身分認（`bare`），不按含值的內容 -/

namespace BareExample

/-- a 寫的一格（有值）。 -/
def v : Cell := ⟨⟨"a", 1⟩, "title", 1, 0, [], "hello", false, false, 1⟩
/-- b 只握有沒有值的副本（`PStep.kept` 送來的）。 -/
def S : State := ⟨[], [v.bare], []⟩
/-- 後到的有值那份。 -/
def T : State := ⟨[], [v], []⟩
def F : Frontier := fun o => if o = "a" then 1 else 0

/-- 舊寫法：`S` 裡要有**原樣**的那一格才算有（含值的內容比）。只給反例用。 -/
def dropByContent (F : Frontier) (S T : State) : State :=
  { drop F S T with
    cells := T.cells.filter (fun c => decide (¬ (below F c.dot ∧ c ∉ S.cells))) }

end BareExample

open BareExample in
/-- (4) 反例與現在的定義：b 只握有沒有值的副本、a 的有值那份後到。照含值的內容比，`drop` 把有值那份當成「b 沒有、而且已被大家確認」丟掉，
收件之後 b 永遠只有沒有值的副本；照 `bare` 比（`HasCopy`，與實作按身分認一致），有值那份留下，收件的結果與沒壓實直接合併相同（有值的勝）。 -/
theorem drop_by_bare_keeps_value :
    v ∉ (dropByContent F S T).cells ∧ (merge S (dropByContent F S T)).cells = [v.bare] ∧
    v ∈ (drop F S T).cells ∧ receive F S T = merge S T ∧ (merge S T).cells = [v] := by
  refine ⟨by decide, by decide, by decide, by decide, by decide⟩

end Onden
