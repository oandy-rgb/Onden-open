/-
段落合併差分測試的執行端（`packages/backend/src/test/leanParagraphMerge.lean.test.ts`）：

  lake env lean --run Onden/ParagraphRun.lean cases.json   （先 `lake build`）

輸入 `{ "cases": [ { "base": ["段", …], "sides": [ {"text":["段"],"kept":[[0,0]],"anchors":[ {"frm":0,"at":[[0,0]]} ]} ],
"order": [[位置, 第幾邊]], "bound": [ [ [1, 1] ] ], "asks": [ {"key":"段","takeOut":true} ] } ], "gates": [ … ] }`：
`sides[k]` 是第 k 邊整篇、沒改的段落（`kept`）、每一塊裡配上的錨點（`anchors`，以那一塊開頭的底稿位置 `frm` 分開；像不像的判斷由呼叫者給）；
`bound[k]` 是第 k 邊黏完之後每一塊要有的 `[底稿段數, 寫的段數]`（黏法是模型的 `groupAll`）；`asks` 是刪掉的段落又出現、要改成問人的那幾段。
輸出每一組配好對的小段 `lined`、切完的各邊小段 `cut`（兩者都是定理講的 `linedAll`、`cutSides`）、照模型合出來的答案 `answer`
（`reject = false`；答不出來是 null），和整篇當一個衝突時的樣子 `whole`。`gates` 是逐行合併收不收的那兩道檢查（`gainsOk`、`losesOk`）。
-/
import Lean.Data.Json
import Std.Data.HashMap
import Onden.ParagraphPairing

open Lean (Json ToJson toJson FromJson fromJson?)
open Onden.ParagraphMerge

structure PieceJson where
  frm : Nat
  len : Nat
  now : List String
  deriving FromJson, ToJson

structure AskJson where
  key : String
  takeOut : Bool
  deriving FromJson

structure AnchorsJson where
  frm : Nat
  «at» : List (List Nat)
  deriving FromJson

structure SideJson where
  text : List String
  kept : List (List Nat)
  anchors : List AnchorsJson
  deriving FromJson

structure Case where
  base : List String
  sides : List SideJson
  order : List (List Nat)
  bound : List (List (List Nat))
  asks : List AskJson
  deriving FromJson

structure TokensJson where
  key : String
  tokens : List String
  deriving FromJson

structure GateJson where
  base : List String
  before : List String
  now : List String
  others : List (List String)
  tok : List TokensJson
  deriving FromJson

def gate (g : GateJson) : Json :=
  let known : Std.HashMap String (List String) := g.tok.foldl (fun m t => m.insert t.key t.tokens) {}
  let tok (p : String) : List String := known.getD p []
  Json.mkObj [("gains", toJson (gainsOk tok g.base g.before g.now g.others)), ("loses", toJson (losesOk tok g.base g.before g.now g.others))]

def pair (r : List Nat) : Nat × Nat := (r.getD 0 0, r.getD 1 0)

def answerJson (a : Answer) : Json :=
  Json.mkObj [("merged", toJson a.merged), ("clean", toJson a.clean), ("offered", toJson a.offered)]

/-- 每個小段往後還要黏幾個（`groupAll` 的輸入）：照 `targets` 一塊一塊湊滿段數。湊不齊的話黏出來就和呼叫者要的不同，對拍看得到。 -/
def glueCounts : List (List Nat) → List Piece → List (Piece × Nat)
  | _, [] => []
  | [], p :: ps => (p, 0) :: glueCounts [] ps
  | t :: ts, p :: ps =>
    let len := t.getD 0 0 - p.len
    let written := t.getD 1 0 - p.now.length
    if len == 0 && written == 0 then (p, 0) :: glueCounts ts ps
    else match glueCounts ([len, written] :: ts) ps with
      | (q, n) :: rest => (p, n + 1) :: (q, n) :: rest
      | [] => [(p, 0)]

/-- 這一邊的猜測：走到第 `i`、`j` 段時跳到下一個錨點。`bound` 黏哪幾個另外填。 -/
def guessOf (s : SideJson) : Guess where
  kept := s.kept.map pair
  untold := fun _ => false
  kinds := fun _ _ _ => false
  glue := fun _ _ => 0
  pick := fun frm i j =>
    let anchors := ((s.anchors.find? fun a => a.frm == frm).map fun a => a.at.map pair).getD []
    (anchors.find? fun a => decide (i ≤ a.1 ∧ j ≤ a.2)).map fun a => (a.1 - i, a.2 - j)

def run (c : Case) : Json :=
  let unglued : List Writer := c.sides.map fun s => ⟨s.text, guessOf s⟩
  let lined := linedAll c.base unglued
  let glued : List Writer := unglued.mapIdx fun k w =>
    -- 照目標黏：整邊一起數要黏幾個，再分回各塊
    let parts := (stretchesOf c.base w).map fun s =>
      (s.frm, (linedPiece ((unglued.map (alone c.base)).eraseIdx k) w s).flatMap (cutAsHeld (lined.eraseIdx k)))
    let counts := (glueCounts (c.bound.getD k []) (parts.flatMap Prod.snd)).map Prod.snd
    let byFrm := (parts.foldl (fun (acc : List (Nat × List Nat) × List Nat) part =>
      (acc.1 ++ [(part.1, acc.2.take part.2.length)], acc.2.drop part.2.length)) ([], counts)).1
    { w with guess := { w.guess with glue := fun frm n => (((byFrm.find? fun x => x.1 == frm).map Prod.snd).getD []).getD n 0 } }
  let cut := cutSides c.base glued
  let order := c.order.map pair
  let pieces (sides : List Side) := toJson (sides.map fun s => s.map fun p => (⟨p.frm, p.len, p.now⟩ : PieceJson))
  Json.mkObj
    [("lined", pieces lined),
     ("cut", pieces cut),
     ("answer", (merge c.base cut order (c.asks.map fun a => ⟨a.key, a.takeOut⟩) false).elim Json.null answerJson),
     ("whole", answerJson (whole c.base cut))]

def main (args : List String) : IO UInt32 := do
  let path :: _ := args | IO.eprintln "要一個輸入檔"; return 1
  let text ← IO.FS.readFile path
  match (do let j ← Json.parse text; pure (← j.getObjValAs? (List Case) "cases", ← j.getObjValAs? (List GateJson) "gates")) with
  | .error e => IO.eprintln e; return 1
  | .ok (cases, gates) =>
    IO.println (Json.mkObj [("results", Json.arr (cases.map run).toArray), ("gates", Json.arr (gates.map gate).toArray)]).compress
    return 0
