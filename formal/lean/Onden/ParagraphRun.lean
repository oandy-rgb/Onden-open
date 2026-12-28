/-
段落合併差分測試的執行端（`packages/backend/src/test/leanParagraphMerge.lean.test.ts`）：

  lake env lean --run Onden/ParagraphRun.lean cases.json   （先 `lake build`）

輸入 `{ "cases": [ { "base": ["段", …], "sides": [ [ [ {"frm":0,"len":1,"now":["段"]} ] ] ], "order": [[位置, 第幾邊]],
"bound": [ [ [1, 1] ] ], "asks": [ {"key":"段","takeOut":true} ] } ] }`：
`sides[k]` 是第 k 邊換掉的幾塊，每塊是配好對的小段（配對由呼叫者給）；`bound[k]` 是第 k 邊黏完之後每一塊要有的 `[底稿段數, 寫的段數]`
（哪幾個小段黏在一起由呼叫者給，黏法是模型的 `groupAll`）；`asks` 是刪掉的段落又出現、要改成問人的那幾段（也由呼叫者給）。輸出每一組切完的各邊小段 `cut`、
照模型合出來的答案 `answer`（`reject = false`；答不出來是 null），和整篇當一個衝突時的樣子 `whole`。
-/
import Lean.Data.Json
import Onden.ParagraphMerge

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

structure Case where
  base : List String
  sides : List (List (List PieceJson))
  order : List (List Nat)
  bound : List (List (List Nat))
  asks : List AskJson
  deriving FromJson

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

def run (c : Case) : Json :=
  let lined : List (List (List Piece)) := c.sides.map fun s => s.map fun st => st.map fun p => ⟨p.frm, p.len, p.now⟩
  let flat : List Side := lined.map List.flatten
  let cut : List Side := flat.zipIdx.map fun (s, k) => groupAll (glueCounts (c.bound.getD k []) (s.flatMap (cutAsHeld (flat.eraseIdx k))))
  let order := c.order.map fun r => (r.getD 0 0, r.getD 1 0)
  Json.mkObj
    [("cut", toJson (cut.map fun s => s.map fun p => (⟨p.frm, p.len, p.now⟩ : PieceJson))),
     ("answer", (merge c.base cut order (c.asks.map fun a => ⟨a.key, a.takeOut⟩) false).elim Json.null answerJson),
     ("whole", answerJson (whole c.base cut))]

def main (args : List String) : IO UInt32 := do
  let path :: _ := args | IO.eprintln "要一個輸入檔"; return 1
  let text ← IO.FS.readFile path
  match Json.parse text >>= fun j => j.getObjValAs? (List Case) "cases" with
  | .error e => IO.eprintln e; return 1
  | .ok cases =>
    IO.println (Json.mkObj [("results", Json.arr (cases.map run).toArray)]).compress
    return 0
