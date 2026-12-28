/-!
搬動段落（`services/noteMerge/moved.ts`、`moveClash.ts`）。

段落用「底稿第幾段」「那一邊第幾段」指。下面這些一律是**輸入**，任意給：哪幾段是搬的（`recordedMoves` 的紀錄，或 `movedParagraphs`
看字猜的）、沒搬的段落怎麼配（`keptPairs`、`pairsToldApart`）、拖動時間、哪些段是標題與拖了哪幾節、「另一邊搬走的這一段，這邊只是行不同嗎」
（`sameByLines`）、「這是切開的嗎」（`cutOf`）。模型照抄的是拿到這些之後的事。
-/
namespace Onden.ParagraphMerge

/-! ## 讀一邊（`readSide`） -/

/-- 沒一段對一段配上的一塊：底稿那幾段、這一邊那幾段（其中一串可以是空的）。 -/
structure Rest where
  inBase : List Nat
  side : List Nat
  deriving Repr, DecidableEq

structure Read where
  /-- `(這一邊第幾段, 底稿第幾段)` -/
  baseOf : List (Nat × Nat)
  rest : List Rest
  /-- 這一邊搬的底稿段落 -/
  moved : List Nat
  /-- 底稿段落在這一邊的順序 -/
  sequence : List Nat
  deriving Repr, DecidableEq

/-- `(底稿, 這一邊)` 的搬移，超出範圍或重複指同一段的不收（紀錄與猜法給的本來就是一對一）。 -/
def tidyMoves (n s : Nat) : List (Nat × Nat) → List (Nat × Nat)
  | [] => []
  | (i, j) :: rest =>
    let t := tidyMoves n s rest
    if i < n ∧ j < s ∧ i ∉ t.map Prod.fst ∧ j ∉ t.map Prod.snd then (i, j) :: t else t

/-- 兩個配對之間的一塊：段數相同就一段對一段，不然記成 `Rest`。 -/
def close (bs ss : List Nat) : List (Nat × Nat) × List Rest :=
  if bs.length = ss.length then (ss.zip bs, []) else ([], [⟨bs, ss⟩])

/-- `kB`、`kS`：沒搬的段落。`pairs`：它們之中第幾個配第幾個（只收往後走的）。 -/
def walkPairs (kB kS : List Nat) : Nat → Nat → List (Nat × Nat) → List (Nat × Nat) × List Rest
  | i, j, [] => close (kB.drop i) (kS.drop j)
  | i, j, (bi, sj) :: more =>
    if i ≤ bi ∧ j ≤ sj ∧ bi < kB.length ∧ sj < kS.length then
      let g := close ((kB.drop i).take (bi - i)) ((kS.drop j).take (sj - j))
      let t := walkPairs kB kS (bi + 1) (sj + 1) more
      (g.1 ++ (kS.getD sj 0, kB.getD bi 0) :: t.1, g.2 ++ t.2)
    else walkPairs kB kS i j more

def baseAt (baseOf : List (Nat × Nat)) (j : Nat) : Option Nat := (baseOf.find? fun p => p.1 == j).map Prod.snd

def readSide (n s : Nat) (moves pairs : List (Nat × Nat)) : Read :=
  let m := tidyMoves n s moves
  let keepB := (List.range n).filter fun i => decide (i ∉ m.map Prod.fst)
  let keepS := (List.range s).filter fun j => decide (j ∉ m.map Prod.snd)
  let w := walkPairs keepB keepS 0 0 pairs
  let baseOf := m.map (fun p => (p.2, p.1)) ++ w.1
  { baseOf, rest := w.2, moved := m.map Prod.fst,
    sequence := (List.range s).flatMap fun j =>
      ((w.2.find? fun x => x.side.head? == some j).map Rest.inBase).getD [] ++ (baseAt baseOf j).toList }

/-! ## 兩邊搬同一段（`laterMoveStands`） -/

/-- 一邊搬了什麼、紀錄上什麼時候拖的（沒有紀錄是 `none`）。 -/
structure Mover where
  seq : List Nat
  moved : List Nat
  time : Nat → Option Nat

def moversOf (rs : List Mover) (i : Nat) : List Nat :=
  (List.range rs.length).filter fun k => decide (i ∈ ((rs[k]?).map Mover.moved).getD [])

def timeOf (rs : List Mover) (i k : Nat) : Option Nat := (rs[k]?).bind fun r => r.time i

/-- 一樣晚時留前面那個（`reduce`）。 -/
def latest (t : Nat → Nat) : Nat → List Nat → Nat
  | a, [] => a
  | a, b :: more => latest t (if t a < t b then b else a) more

/-- 第 `k` 邊把它搬的第 `i` 段讓出去。 -/
def loses (rs : List Mover) (k i : Nat) : Bool :=
  match moversOf rs i with
  | a :: b :: more =>
    (a :: b :: more).all (fun m => (timeOf rs i m).isSome) && decide (k ∈ moversOf rs i)
      && latest (fun m => (timeOf rs i m).getD 0) a (b :: more) != k
  | _ => false

def settle (rs : List Mover) : List Mover :=
  rs.mapIdx fun k r => { r with moved := r.moved.filter fun i => !loses rs k i }

/-! ## 排出順序（`movedOrder`） -/

def insertAfter (f i : Nat) : List Nat → List Nat
  | [] => [i]
  | x :: xs => if x = f then x :: i :: xs else x :: insertAfter f i xs

/-- 往前找要接在誰後面。`back`：它在這一邊前面的段落，近的在前；`to`：不能排到這個位置（含）之後；`best`：目前最後面的那個與它的位置加一。 -/
def behind (list : List Nat) (to : Nat) (others : Nat → Bool) : List Nat → Option (Nat × Nat) → Option (Nat × Nat)
  | [], best => best
  | q :: back, best =>
    if q ∈ list then
      let here := list.idxOf q
      let best' := if decide (here < to) && decide ((best.map Prod.snd).getD 0 < here + 1) then some (q, here + 1) else best
      if others q then behind list to others back best' else best'
    else behind list to others back best

/-- 放下這一邊順序裡的第 `s` 段（它搬的）。 -/
def place (others : Nat → Bool) (seq : List Nat) (list : List Nat) (s i : Nat) : List Nat :=
  let out := list.erase i
  let to := (((seq.drop (s + 1)).find? fun q => !others q && decide (q ∈ out)).map fun q => out.idxOf q).getD out.length
  match behind out to others (seq.take s).reverse none with
  | none => i :: out
  | some (f, _) => insertAfter f i out

def placeSide (movedBy : List Nat) (r : Mover) (list : List Nat) : List Nat :=
  let others i := decide (i ∈ movedBy) && decide (i ∉ r.moved)
  (List.range r.seq.length).foldl (fun list s =>
    let i := r.seq.getD s 0
    if i ∈ r.moved then place others r.seq list s i else list) list

def movedByAll (rs : List Mover) : List Nat := rs.flatMap Mover.moved

/-- 所有搬移給出的順序（檢查之前）。 -/
def orderList (n : Nat) (rs : List Mover) : List Nat :=
  rs.foldl (fun list r => placeSide (movedByAll rs) r list) ((List.range n).filter fun i => decide (i ∉ movedByAll rs))

/-- 這一邊對順序有話說的段落：自己搬的，和沒有人搬的。 -/
def speaks (movedBy : List Nat) (r : Mover) (i : Nat) : Bool := decide (i ∈ r.moved) || decide (i ∉ movedBy)

def fits (rs : List Mover) (o : List Nat) : Bool :=
  rs.all fun r => (r.seq.filter (speaks (movedByAll rs) r)).isSublist o

def movedOrder (n : Nat) (rs : List Mover) : Option (List Nat) :=
  let o := orderList n rs
  if fits rs o && o.length == n then some o else none

/-- 實作先照文字排各邊（`fixed`），再定誰讓、再排順序。`key`：那一邊的整篇。 -/
def orderFor (n : Nat) (sides : List (String × Mover)) : Option (List Nat) :=
  movedOrder n (settle ((sides.mergeSort fun a b => decide (a.1 ≤ b.1)).map Prod.snd))

/-! ## 讓出去的段落最後在哪（`putElsewhere`） -/

/-- 讓出去的段落，各帶著「它前面有幾段是照這一邊放的」。 -/
def places (lost : Nat → Bool) (stands : Nat → Bool) : Nat → List Nat → List (Nat × Nat)
  | _, [] => []
  | before, i :: more =>
    if lost i then (i, before) :: places lost stands before more
    else places lost stands (if stands i then before + 1 else before) more

def putElsewhere (movedBy : List Nat) (r : Mover) (lost : List Nat) (order : List Nat) : List Nat :=
  if lost.isEmpty then [] else
    let stands i := decide (i ∈ r.moved) || decide (i ∉ movedBy)
    let had := places (fun i => decide (i ∈ lost)) stands 0 r.seq
    let got := places (fun i => decide (i ∈ lost)) stands 0 (order.filter fun i => decide (i ∈ r.seq))
    let elsewhere := (had.filter fun p => ((got.find? fun q => q.1 == p.1).map Prod.snd) != some p.2).map Prod.fst
    let mine := (had.map Prod.fst).filter fun i => decide (i ∉ elsewhere)
    let now := (got.map Prod.fst).filter fun i => decide (i ∉ elsewhere)
    elsewhere ++ ((List.range mine.length).filter fun k => now[k]? != mine[k]?).filterMap fun k => mine[k]?

/-! ## 照新順序重排一邊（`laidOut`） -/

structure Section where
  frm : Nat
  to : Nat
  level : Nat
  deriving Repr, DecidableEq

structure Layout where
  r : Read
  /-- 讀字的判斷：另一邊搬走的這一段，這邊的版本跟得過去嗎 -/
  follows : Nat → Nat → Bool
  isCut : Nat → List Nat → Bool
  /-- 這一邊第幾段是幾級標題（0 不是） -/
  level : Nat → Nat
  /-- 別邊整節拖的那幾節 -/
  sections : List Section

/-- `at.get(b) === at.get(a) + 1`。 -/
def next_to (order : List Nat) (a b : Nat) : Bool := order.idxOf b == order.idxOf a + 1

def adjacent (order : List Nat) : List Nat → Bool
  | a :: b :: more => next_to order a b && adjacent order (b :: more)
  | _ => true

def cheapest (holds : List Section) : Option Section :=
  holds.foldl (fun best x => match best with
    | none => some x
    | some y => if x.level < y.level then some x else some y) none

/-- 一塊沒有底稿段落的新段落，各段接在哪個底稿段落後面（`none`：最前面）。 -/
def added (L : Layout) (s : Nat) (order : List Nat) (others : Nat → Bool) (run : List Nat) : List (Option Nat × List Nat) :=
  match run with
  | [] => []
  | first :: _ =>
    let back := ((List.range first).filterMap (baseAt L.r.baseOf)).reverse
    let key := back.head?
    let last := run.getLastD first
    let next := (List.range' (last + 1) (s - (last + 1))).findSome? (baseAt L.r.baseOf)
    let holds (x : Section) (i : Option Nat) := i.elim false fun i => decide (x.frm ≤ i) && decide (i < x.to)
    let went : Option (Nat × List Nat × List Nat) :=
      (cheapest (L.sections.filter fun x => holds x key && !holds x next)).map fun x =>
        let along := run.takeWhile fun j => !(decide (0 < L.level j) && decide (L.level j ≤ x.level))
        (x.level, along, run.drop along.length)
    let along := went.elim [] fun w => [(key, w.2.1)]
    let left := went.elim run fun w => w.2.2
    let between := match key, next with
      | some a, some b => others a && others b && next_to order a b
      | _, _ => false
    let at_ := if between then key else back.find? fun i => !others i
    along ++ (if left.isEmpty then [] else [(at_, left)])

/-- 一塊 `Rest` 放進哪裡；`none`：這一邊改的和別邊的搬移合不起來。 -/
def placeRest (L : Layout) (s : Nat) (order : List Nat) (others : Nat → Bool) (x : Rest) : Option (List (Option Nat × List Nat)) :=
  match x.inBase with
  | [] => some (added L s order others x.side)
  | first :: more =>
    if x.inBase.any others && !x.side.isEmpty && !(more.isEmpty && L.isCut first x.side) then none
    else if !x.side.isEmpty && !adjacent order x.inBase then none
    else some [(some first, x.side)]

def allSome {α : Type} : List (Option α) → Option (List α)
  | [] => some []
  | none :: _ => none
  | some a :: more => (allSome more).map (a :: ·)

/-- 照順序把掛在每個位置的段落接起來。 -/
def gather (order : List Nat) (entries : List (Option Nat × List Nat)) : List Nat :=
  (none :: order.map some).flatMap fun k => (entries.filter fun e => e.1 == k).flatMap Prod.snd

/-- 回的是這一邊的段落（第幾段）在新順序裡的排法。配得到底稿的排在那段底稿的位置，沒配到的那一塊排在它第一段底稿的位置。 -/
def laidOut (L : Layout) (s : Nat) (movedBy order : List Nat) : Option (List Nat) :=
  let others i := decide (i ∈ movedBy) && decide (i ∉ L.r.moved)
  if L.r.baseOf.any (fun p => others p.2 && !L.follows p.2 p.1) then none else
    (allSome (L.r.rest.map (placeRest L s order others))).map fun entries =>
      gather order (L.r.baseOf.map (fun p => (some p.2, [p.1])) ++ entries.flatten)

/-! ## 併段撞上搬移（`moveBeatsJoin`） -/

/-- 併段在兩段之間留下的東西。 -/
def GLUE : List String := ["\n", "", " "]

/-- `xs` 用 `glue` 接起來。 -/
def glued (glue : String) : List String → String
  | [] => ""
  | x :: more => more.foldl (fun t y => t ++ glue ++ y) x

/-- 從 `frm` 起接到長度夠了為止，接得出 `v` 就回段數。 -/
def joinLoop (B : List String) (v glue : String) (frm : Nat) : Nat → Nat → String → Option (Nat × Nat)
  | 0, _, _ => none
  | fuel + 1, to, text =>
    if text.length < v.length ∧ to < B.length then joinLoop B v glue frm fuel (to + 1) (text ++ glue ++ B.getD to "")
    else if frm + 1 < to ∧ text = v then some (frm, to) else none

def joinOf (B : List String) (starts : List Nat) (v : String) : Option (Nat × Nat) :=
  starts.findSome? fun frm => GLUE.findSome? fun g => joinLoop B v g frm (B.length + 1) (frm + 1) (B.getD frm "")

def draggedApart (moved seq : List Nat) (frm to : Nat) : Bool :=
  (List.range' frm (to - 1 - frm)).any fun i =>
    decide (i ∈ seq) && decide (i + 1 ∈ seq) && !next_to seq i (i + 1) && (decide (i ∈ moved) || decide (i + 1 ∈ moved))

/-- 一邊的一段換成什麼。`others`：別邊的（搬了誰、順序），只算搬過東西的。 -/
def undoJoin (B held : List String) (others : List (List Nat × List Nat)) (v : String) : List String :=
  if others.isEmpty || decide (v ∈ B) then [v] else
    let starts := (List.range B.length).filter fun i =>
      B.count (B.getD i "") == 1 && decide (B.getD i "" ∉ held) && v.startsWith (B.getD i "")
    match joinOf B starts v with
    | none => [v]
    | some (frm, to) =>
      if others.any (fun o => draggedApart o.1 o.2 frm to) then (B.drop frm).take (to - frm) else [v]

end Onden.ParagraphMerge
