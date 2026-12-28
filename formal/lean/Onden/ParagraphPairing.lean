import Onden.ParagraphMerge

/-!
配對本身的模型（`cut.ts` 的 `paragraphChanges` 之後到 `cutStretches`，加上 `lines.ts` 的 `agreeOnLines` 最後那道檢查）。

「像不像」的每一個判斷都是任意的輸入（`Guess`），所以這裡的定理對程式任何一次猜測都成立。模型照抄的是**拿到判斷之後**的迴圈：
`lineUp` 怎麼前進、沒配到的那一段怎麼交出去、`cutAtShared` 怎麼從旁邊切開、`bound` 的黏合。
-/
namespace Onden.ParagraphMerge

/-! ## 換掉的幾塊（`compose.ts` 的 `paragraphChanges`） -/

/-- 底稿的 `[frm, to)` 被換成 `now`。 -/
structure Stretch where
  frm : Nat
  to : Nat
  now : List Para

/-- 兩段「沒改的段落」之間的那一塊；什麼都沒有就不算。 -/
def between (side : List Para) (i bi j sj : Nat) : List Stretch :=
  if i < bi ∨ j < sj then [⟨i, bi, (side.drop j).take (sj - j)⟩] else []

/-- `kept`：`keptPairs` 認定沒改的 `(底稿第幾段, 這一版第幾段)`，任意給。只收往後走、兩邊字相同的那些（`keptPairs` 交的都是）。 -/
def stretches (base side : List Para) : Nat → Nat → List (Nat × Nat) → List Stretch
  | i, j, [] => if i < base.length ∨ j < side.length then [⟨i, base.length, side.drop j⟩] else []
  | i, j, (bi, sj) :: rest =>
    if i ≤ bi ∧ j ≤ sj ∧ bi < base.length ∧ base[bi]? = side[sj]? then
      between side i bi j sj ++ stretches base side (bi + 1) (sj + 1) rest
    else stretches base side i j rest

/-! ## 配對（`cut.ts` 的 `lineUp`） -/

/-- 底稿段落一段配一段地交出去；沒得配的那幾段各拿到空的。 -/
def each : Nat → Nat → List Para → List Piece
  | _, 0, _ => []
  | frm, n + 1, now => ⟨frm, 1, now.take 1⟩ :: each (frm + 1) n (now.drop 1)

/-- `flush`：兩個錨點之間沒配到的那一段。`sameKinds`：兩邊段數相同時，種類是不是一一相同（讀字的判斷，任意給）。 -/
def flush (sameKinds : Bool) (frm len : Nat) (now : List Para) : List Piece :=
  if (len = now.length ∧ sameKinds) ∨ now = [] then each frm len now else [⟨frm, len, now⟩]

/-- `lineUp` 的迴圈。`pick i j`：站在第 `i`、`j` 段時，像不像的分數要跳過幾段配上哪一對（`none`：兩邊各往前一段）。
超出這一塊的配對當作沒有（程式裡超出的分數是 0，配不上）。 -/
def lineUpLoop (pick : Nat → Nat → Option (Nat × Nat)) (kinds : Nat → Nat → Bool) (frm len : Nat) (now : List Para) :
    Nat → Nat → Nat → Nat → Nat → List Piece
  | 0, _, _, gi, gj => flush (kinds gi gj) (frm + gi) (len - gi) (now.drop gj)
  | fuel + 1, i, j, gi, gj =>
    if i < len ∧ j < now.length then
      match pick i j with
      | none => lineUpLoop pick kinds frm len now fuel (i + 1) (j + 1) gi gj
      | some (di, dj) =>
        if i + di < len ∧ j + dj < now.length then
          flush (kinds gi gj) (frm + gi) (i + di - gi) ((now.drop gj).take (j + dj - gj))
            ++ ⟨frm + (i + di), 1, (now.drop (j + dj)).take 1⟩
              :: lineUpLoop pick kinds frm len now fuel (i + di + 1) (j + dj + 1) (i + di + 1) (j + dj + 1)
        else lineUpLoop pick kinds frm len now fuel (i + 1) (j + 1) gi gj
    else flush (kinds gi gj) (frm + gi) (len - gi) (now.drop gj)

/-- 對一邊的猜測，全部任意。以一塊開頭的底稿位置（`frm`）分開給。 -/
structure Guess where
  kept : List (Nat × Nat)
  /-- `copiesUntold`：整塊不配。 -/
  untold : Nat → Bool
  pick : Nat → Nat → Nat → Option (Nat × Nat)
  kinds : Nat → Nat → Nat → Bool
  /-- `bound`：第幾個小段往後還要黏幾個。 -/
  glue : Nat → Nat → Nat

/-- `piecesOf`。 -/
def piecesOf (g : Guess) (s : Stretch) : List Piece :=
  if g.untold s.frm then [⟨s.frm, s.to - s.frm, s.now⟩]
  else lineUpLoop (g.pick s.frm) (g.kinds s.frm) s.frm (s.to - s.frm) s.now (s.to - s.frm + s.now.length) 0 0 0 0

/-! ## 從旁邊切開（`cut.ts` 的 `cutAtShared`） -/

/-- 別的邊插在第 `at_` 段前面的那幾串（`added`）。 -/
def addedAt (others : List Side) (at_ : Nat) : List (List Para) :=
  (others.map fun o => paragraphs (o.filter fun p => p.len == 0 && p.frm == at_)).filter fun u => !u.isEmpty

def longest (runs : List (List Para)) : Nat := (runs.map List.length).foldl max 0

/-- 開頭與結尾各有幾段是別的邊也加在那裡的。 -/
def sharedHead (others : List Side) (p : Piece) : Nat :=
  longest (((addedAt others p.frm).filter fun u => p.now.take u.length == u).filter fun u => decide (u.length < p.now.length))

def sharedTail (others : List Side) (p : Piece) : Nat :=
  longest ((addedAt others (p.frm + p.len)).filter fun u =>
    decide (u.length < p.now.length - sharedHead others p) && p.now.drop (p.now.length - u.length) == u)

/-- 切掉開頭 `head` 段、結尾 `tail` 段之後剛好一段對一段才切。 -/
def cutOff (head tail : Nat) (p : Piece) : List Piece :=
  if p.len = 0 ∨ p.now.length ≤ p.len then [p] else
    if head + p.len + tail = p.now.length then
      [⟨p.frm, 0, p.now.take head⟩, ⟨p.frm, p.len, (p.now.drop head).take p.len⟩, ⟨p.frm + p.len, 0, p.now.drop (head + p.len)⟩].filter nonEmpty
    else [p]

def cutAtShared (others : List Side) (p : Piece) : List Piece := cutOff (sharedHead others p) (sharedTail others p) p

/-- 同一個地方接連的兩筆插入併成一筆。 -/
def addedOnce : List Piece → List Piece
  | [] => []
  | p :: ps =>
    match addedOnce ps with
    | q :: rest => if p.len = 0 ∧ q.len = 0 ∧ p.frm = q.frm then ⟨p.frm, 0, p.now ++ q.now⟩ :: rest else p :: q :: rest
    | [] => [p]

/-! ## 整個 `cutStretches` -/

/-- 一版整篇，和對它的猜測。 -/
structure Writer where
  text : List Para
  guess : Guess

def stretchesOf (base : List Para) (w : Writer) : List Stretch := stretches base w.text 0 0 w.guess.kept

/-- 每一邊單獨配對的結果（`alone` 攤平，`places`）。 -/
def alone (base : List Para) (w : Writer) : Side := (stretchesOf base w).flatMap (piecesOf w.guess)

/-- `lined` 的一塊。 -/
def linedPiece (others : List Side) (w : Writer) (s : Stretch) : List Piece :=
  addedOnce ((piecesOf w.guess s).flatMap (cutAtShared others))

/-- `lined` 的一邊。 -/
def linedSide (base : List Para) (ws : List Writer) (k : Nat) (w : Writer) : Side :=
  (stretchesOf base w).flatMap (linedPiece ((ws.map (alone base)).eraseIdx k) w)

def linedAll (base : List Para) (ws : List Writer) : List Side := ws.mapIdx fun k w => linedSide base ws k w

/-- 一塊：照別邊重切（`cutAsHeld`），再黏（`bound`）。 -/
def cutStretch (others : List Side) (w : Writer) (frm : Nat) (ps : List Piece) : List Piece :=
  groupAll ((ps.flatMap (cutAsHeld others)).mapIdx fun n p => (p, w.guess.glue frm n))

/-- `cutStretches` 交給組合的那幾邊。 -/
def cutSide (base : List Para) (ws : List Writer) (k : Nat) (w : Writer) : Side :=
  (stretchesOf base w).flatMap fun s =>
    cutStretch ((linedAll base ws).eraseIdx k) w s.frm (linedPiece ((ws.map (alone base)).eraseIdx k) w s)

def cutSides (base : List Para) (ws : List Writer) : List Side := ws.mapIdx fun k w => cutSide base ws k w

/-- 每一筆插入的 `(位置, 第幾邊)`。 -/
def slots (sides : List Side) : List (Nat × Nat) :=
  (List.range sides.length).flatMap fun k => ((sides.getD k []).filter fun p => p.len == 0).map fun p => (p.frm, k)

/-- 重播只決定插入的先後：任何一種比法排出來的順序。 -/
def replayOrder (before : Nat × Nat → Nat × Nat → Bool) (sides : List Side) : List (Nat × Nat) := (slots sides).mergeSort before

/-! ## 段落裡的行收不收（`lines.ts` 的 `agreeOnLines` 最後那一步，`check.ts` 的 `gainsUntyped`、`losesUntouched`） -/

/-- `tok`：一段裡有哪些「字」（`travellersOf`，任意給）。 -/
def held (tok : Para → List String) (text : List Para) (x : String) : Nat := (text.flatMap tok).count x

/-- `now` 沒有比 `before` 多出別邊沒打那麼多次的字。 -/
def gainsOk (tok : Para → List String) (base before now : List Para) (others : List (List Para)) : Bool :=
  (now.flatMap tok).all fun x => decide (held tok now x ≤ held tok before x + (others.map fun o => held tok o x - held tok base x).sum)

/-- `now` 沒有比 `before` 少掉別邊沒刪那麼多次的字。 -/
def losesOk (tok : Para → List String) (base before now : List Para) (others : List (List Para)) : Bool :=
  (before.flatMap tok).all fun x => decide (held tok before x ≤ held tok now x + (others.map fun o => held tok base x - held tok o x).sum)

/-- `proposal`（哪一段認成哪一段、逐行合出什麼，全部任意）只有每一邊都過兩道檢查、讀回去是想要的段落（`reads`）才收。 -/
def agreeLines (tok : Para → List String) (base : List Para) (sides proposal : List (List Para)) (reads : Bool) : List (List Para) :=
  if reads && proposal.length == sides.length &&
      (List.range sides.length).all (fun k =>
        gainsOk tok base (sides.getD k []) (proposal.getD k []) (sides.eraseIdx k)
          && losesOk tok base (sides.getD k []) (proposal.getD k []) (sides.eraseIdx k))
  then proposal else sides

end Onden.ParagraphMerge
