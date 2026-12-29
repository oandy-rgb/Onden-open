/-!
段落合併的模型（`packages/backend/src/services/noteMerge/`）。

一段＝它的字（`Para`）；段與段之間的空白不在模型裡。「哪一段改成哪一段」（`cut.ts` 的 `lineUp`、哪幾段的字搬來搬去、
插在同一個地方的兩邊誰先、哪一段是刪掉的段落「改過的樣子」）一律是**輸入**，任意給；模型只做拿到之後的事。
-/
namespace Onden.ParagraphMerge

abbrev Para := String

/-- 一邊把底稿第 `frm` 段起的 `len` 段換成 `now`（`cut.ts` 的 `Placed`）；`len = 0` 是插在第 `frm` 段之前。 -/
structure Piece where
  frm : Nat
  len : Nat
  now : List Para
  deriving Repr, DecidableEq

/-- 這串小段剛好把底稿的 `[a, b)` 切開：一段接一段，不重疊、不缺。 -/
def Covers : Nat → Nat → List Piece → Prop
  | a, b, [] => a = b
  | a, b, p :: ps => p.frm = a ∧ Covers (a + p.len) b ps

def coversB : Nat → Nat → List Piece → Bool
  | a, b, [] => a == b
  | a, b, p :: ps => p.frm == a && coversB (a + p.len) b ps

/-! ## 切段（`cut.ts`） -/

/-- 另一邊在 `[frm, frm+len)` 裡起頭的小段（`cutAsHeld` 的 `theirs`）：第一個位置上的插入不算。 -/
def theirsAt (other : List Piece) (frm len : Nat) : List Piece :=
  (List.range' frm len).flatMap fun i => other.filter fun p => p.frm == i && (i != frm || p.len != 0)

/-- 把自己的段落照另一邊的切法分給那幾個小段。 -/
def cutLike : List Para → List Piece → List Piece
  | _, [] => []
  | rest, p :: ps => { p with now := rest.take p.now.length } :: cutLike (rest.drop p.now.length) ps

def paragraphs (ps : List Piece) : List Para := ps.flatMap Piece.now

def nonEmpty (p : Piece) : Bool := p.len != 0 || !p.now.isEmpty

/-- `wrote` 在 `now` 裡第一次整串出現的位置。 -/
def findRun (wrote now : List Para) : Option Nat :=
  (List.range now.length).find? fun i => (now.drop i).take wrote.length == wrote

/-- 用另一邊 `theirs` 的切法切 `piece`，切得出來才有答案。 -/
def cutBy (piece : Piece) (theirs : List Piece) : Option (List Piece) :=
  let wrote := paragraphs theirs
  if wrote.length < piece.len ∨ piece.now.length ≤ wrote.length then none else
    (findRun wrote piece.now).map fun k =>
      let before : Piece := ⟨piece.frm, 0, piece.now.take k⟩
      let after : Piece := ⟨piece.frm + piece.len, 0, piece.now.drop (k + wrote.length)⟩
      (before :: cutLike (piece.now.drop k) theirs ++ [after]).filter nonEmpty

/-- `cutAsHeld`：另一邊要**剛好切開**同樣那幾段底稿（`coversB`），才照它的切法。 -/
def cutAsHeld (others : List (List Piece)) (piece : Piece) : List Piece :=
  if piece.len = 0 ∨ piece.now.length ≤ piece.len then [piece] else
    (others.findSome? fun other =>
      let theirs := theirsAt other piece.frm piece.len
      if coversB piece.frm (piece.frm + piece.len) theirs then cutBy piece theirs else none).getD [piece]

/-- 2026-12-27 之前的寫法：只比段數。只用來寫反例。 -/
def cutAsHeldByCount (others : List (List Piece)) (piece : Piece) : List Piece :=
  if piece.len = 0 ∨ piece.now.length ≤ piece.len then [piece] else
    (others.findSome? fun other =>
      let theirs := theirsAt other piece.frm piece.len
      if (theirs.map Piece.len).sum = piece.len then cutBy piece theirs else none).getD [piece]

def glue (p q : Piece) : Piece := { frm := p.frm, len := p.len + q.len, now := p.now ++ q.now }

/-- `bound` 的最後一步：每個小段帶著「往後還要黏幾個」（哪幾個要黏是輸入）。 -/
def group : Piece → Nat → List (Piece × Nat) → List Piece
  | cur, 0, [] => [cur]
  | cur, 0, (q, m) :: rest => cur :: group q m rest
  | cur, _ + 1, [] => [cur]
  | cur, n + 1, (q, m) :: rest => group (glue cur q) (max n m) rest

def groupAll : List (Piece × Nat) → List Piece
  | [] => []
  | (p, n) :: rest => group p n rest

/-! ## 合併（`compose.ts`） -/

/-- 一邊改過的地方，照底稿順序。 -/
abbrev Side := List Piece

/-- 幾邊換掉的範圍疊在一起的一塊底稿 `[frm, to)`。 -/
structure Span where
  frm : Nat
  to : Nat

/-- 依起點插進已排好的串（同起點保持原來的先後）。 -/
def insertByFrm (x : Piece) : List Piece → List Piece
  | [] => [x]
  | y :: ys => if x.frm < y.frm then x :: y :: ys else y :: insertByFrm x ys

/-- 所有換掉底稿的小段（`len > 0`），照起點排。 -/
def replaced (sides : List Side) : List Piece :=
  (sides.flatten.filter fun p => p.len != 0).foldr insertByFrm []

/-- 從左到右把重疊的併成一塊。`cur` 是正在長的那一塊。 -/
def sweep : Span → List Piece → List Span
  | cur, [] => [cur]
  | cur, p :: ps =>
    if p.frm < cur.to then sweep ⟨cur.frm, max cur.to (p.frm + p.len)⟩ ps
    else cur :: sweep ⟨p.frm, p.frm + p.len⟩ ps

def spansOf : List Piece → List Span
  | [] => []
  | p :: ps => sweep ⟨p.frm, p.frm + p.len⟩ ps

/-- 插入落在某一塊**裡面**（邊上不算）。 -/
def inside (spans : List Span) (at_ : Nat) : Bool := spans.any fun s => decide (s.frm < at_ ∧ at_ < s.to)

/-- 第 `k` 邊在這一塊裡的小段：換掉的，加上落在裡面的插入，照它自己的順序。 -/
def mine (side : Side) (sp : Span) : List Piece :=
  side.filter fun p => if p.len = 0 then decide (sp.frm < p.frm ∧ p.frm < sp.to) else decide (sp.frm ≤ p.frm ∧ p.frm < sp.to)

/-- 這一邊在 `[i, to)` 放的是什麼（`sideOfSpan`）。 -/
def fill (base : List Para) (to : Nat) : Nat → List Piece → List Para
  | i, [] => (base.drop i).take (to - i)
  | i, p :: ps => (base.drop i).take (p.frm - i) ++ p.now ++ fill base to (p.frm + p.len) ps

def sideOfSpan (base : List Para) (side : Side) (sp : Span) : List Para := fill base sp.to sp.frm (mine side sp)

/-- 這一邊整篇的樣子。 -/
def textOf (base : List Para) (side : Side) : List Para := fill base base.length 0 side

/-- 參與這一塊的是哪幾邊（在裡面換過、或插過段落的），照第幾邊排。 -/
def participants (sides : List Side) (sp : Span) : List Nat :=
  (List.range sides.length).filter fun k => !(mine (sides.getD k []) sp).isEmpty

def versions (base : List Para) (sides : List Side) (sp : Span) : List (List Para) :=
  (participants sides sp).map fun k => sideOfSpan base (sides.getD k []) sp

def winner (base : List Para) (sides : List Side) (sp : Span) : List Para := (versions base sides sp).headD []

/-- 和贏的那一份不一樣的版本。 -/
def others (base : List Para) (sides : List Side) (sp : Span) : List (List Para) :=
  ((versions base sides sp).filter fun v => v != winner base sides sp).eraseDups

/-- 第 `k` 邊插在第 `at_` 段前面、不在任何一塊裡面的段落。同一邊在同一個地方有兩筆時取後面那筆（和實作的 `Map.set` 一樣）。 -/
def insertedAt (spans : List Span) (side : Side) (at_ : Nat) : List Para :=
  if inside spans at_ then [] else
    ((side.filter fun p => p.len == 0 && p.frm == at_).getLast?.map Piece.now).getD []

/-- 插在同一個地方的兩邊都加了同一段時只放一次；同一邊自己寫兩次就是兩次。 -/
def addFrom (here : List Para) : List Para → List Para → List Para
  | _, [] => []
  | seen, u :: us => (if here.count u < (seen ++ [u]).count u then [u] else []) ++ addFrom here (seen ++ [u]) us

def addRun (here run : List Para) : List Para := here ++ addFrom here [] run

/-- `order`：插入的先後（位置、第幾邊），由重播決定，是輸入。 -/
def insertions (spans : List Span) (sides : List Side) (order : List (Nat × Nat)) (at_ : Nat) : List Para :=
  (order.filter fun r => r.1 == at_).foldl (fun here r => addRun here (insertedAt spans (sides.getD r.2 []) at_)) []

/-- 沒有任何一塊的位置 `i .. i+k-1`：前面的插入，再來底稿那一段。 -/
def plain (base : List Para) (ins : Nat → List Para) (i k : Nat) : List Para :=
  (List.range' i k).flatMap fun j => ins j ++ (base[j]?).toList

def walk (base : List Para) (ins : Nat → List Para) (body : Span → List Para) : Nat → List Span → List Para
  | i, [] => plain base ins i (base.length + 1 - i)
  | i, sp :: rest => plain base ins i (sp.frm - i) ++ ins sp.frm ++ body sp ++ walk base ins body sp.to rest

/-- 內文。 -/
def composed (base : List Para) (sides : List Side) (order : List (Nat × Nat)) : List Para :=
  let spans := spansOf (replaced sides)
  walk base (insertions spans sides order) (winner base sides) 0 spans

/-- 給人選的版本。 -/
def offered (base : List Para) (sides : List Side) : List (List Para) :=
  (spansOf (replaced sides)).flatMap (others base sides)

/-! ## 刪掉的段落又出現就改成問人（`compose.ts` 的 `askedWhereRemoved`） -/

/-- 要問的一段：`key` 是內文裡的那一段，讀字判斷出它是某段底稿改過的樣子，而有一邊把那段底稿刪了（`removedYetShown`）。
`takeOut`：刪的那一邊比較優先（`remover < mover`），內文拿掉這一段、它放進給人選的版本；不然內文照留，給人選的版本是「刪掉」（空的）。 -/
structure Ask where
  key : Para
  takeOut : Bool
  deriving Repr, DecidableEq

/-- 這一問給人選的版本。 -/
def Ask.offer (a : Ask) : List Para := if a.takeOut then [a.key] else []

/-- 照順序一問一問做，交出新的內文。要問的那一段不在內文裡（`!unit`）就做不了（`none`，整篇請你選）。
實作另外三種做不了的情形（底稿那段不只一份、不夠像、已經在別的衝突裡）是讀字與位置的判斷，併在 `merge` 的 `reject` 裡。 -/
def askAll : List Ask → List Para → Option (List Para)
  | [], out => some out
  | a :: rest, out =>
    if a.key ∈ out then askAll rest (if a.takeOut then out.erase a.key else out) else none

/-! ## 出口檢查（`compose.ts` 的 `heldMoreThanByAny`、`check.ts` 的 `breaksTheTexts` 按段落的那一半） -/

/-- 某一段顯示超過一次，而底稿和每一邊都沒有那麼多次。 -/
def heldMoreThanByAny (merged : List Para) (inputs : List (List Para)) : Bool :=
  merged.any fun u => decide (1 < merged.count u) && inputs.all fun i => decide (i.count u < merged.count u)

/-- 某樣東西至少要顯示幾份（`check.ts` 的 `fewestShown`）：底稿有 `was` 份、各邊有 `held` 份。底稿的份數減掉每一邊各自拿走的（兩邊可能拿走的是不同的一份），
再加上每一邊都多出來的。 -/
def fewestShown (was : Nat) (held : List Nat) : Nat :=
  (was - (held.map (was - ·)).sum) + (held.min?.getD 0 - was)

def breaksParagraphs (base : List Para) (texts : List (List Para)) (merged beside : List Para) : Bool :=
  texts.any fun side => side.any fun u =>
    decide (merged.count u + beside.count u < side.count u - base.count u)
      || decide (merged.count u < fewestShown (base.count u) (texts.map (·.count u)))

structure Answer where
  merged : List Para
  clean : Bool
  offered : List (List Para)
  deriving Repr, DecidableEq

/-- 整篇當成一個衝突：顯示第一邊，其他每一邊整篇給人選。 -/
def whole (base : List Para) (sides : List Side) : Answer :=
  let texts := sides.map (textOf base)
  { merged := texts.headD base, clean := false, offered := texts.drop 1 }

/-- 整個流程。`asks`：刪掉的段落又出現、要改成問人的那幾段，任意給（空的＝沒走到這一步）。
`reject`：實作另外那些讀字的檢查（`losesAChange`、`mayPasteTwice`、按字元與詞數的重複，以及 `askedWhereRemoved` 做不了）要不要退回整篇，任意給。
順序和實作一樣：先查「某一段會顯示兩次」（看問之前的內文），再做那一步，再查內文與選項。
`none`：這條路答不出來（某一段會顯示兩次），實作改走別的路。 -/
def merge (base : List Para) (sides : List Side) (order : List (Nat × Nat)) (asks : List Ask) (reject : Bool) : Option Answer :=
  let texts := sides.map (textOf base)
  let composedOut := composed base sides order
  if heldMoreThanByAny composedOut (base :: texts) then none else
    match askAll asks composedOut with
    | none => some (whole base sides)
    | some out =>
      let off := offered base sides ++ asks.map Ask.offer
      if reject || breaksParagraphs base texts out off.flatten then some (whole base sides)
      else some { merged := out, clean := off.isEmpty, offered := off }

end Onden.ParagraphMerge
