/-
段落合併差分測試的執行端（`packages/backend/src/test/leanParagraphMerge.lean.test.ts`）：

  lake env lean --run Onden/ParagraphRun.lean cases.json   （先 `lake build`）

輸入 `{ "cases": [ { "base": ["段", …], "sides": [ [ [ {"frm":0,"len":1,"now":["段"]} ] ] ], "order": [[位置, 第幾邊]] } ] }`：
`sides[k]` 是第 k 邊換掉的幾塊，每塊是配好對的小段（配對由呼叫者給）。輸出每一組切完的各邊小段 `cut`、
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

structure Case where
  base : List String
  sides : List (List (List PieceJson))
  order : List (List Nat)
  deriving FromJson

def answerJson (a : Answer) : Json :=
  Json.mkObj [("merged", toJson a.merged), ("clean", toJson a.clean), ("offered", toJson a.offered)]

def run (c : Case) : Json :=
  let lined : List (List (List Piece)) := c.sides.map fun s => s.map fun st => st.map fun p => ⟨p.frm, p.len, p.now⟩
  let flat : List Side := lined.map List.flatten
  let cut : List Side := flat.zipIdx.map fun (s, k) => s.flatMap (cutAsHeld (flat.eraseIdx k))
  let order := c.order.map fun r => (r.getD 0 0, r.getD 1 0)
  Json.mkObj
    [("cut", toJson (cut.map fun s => s.map fun p => (⟨p.frm, p.len, p.now⟩ : PieceJson))),
     ("answer", (merge c.base cut order false).elim Json.null answerJson),
     ("whole", answerJson (whole c.base cut))]

def main (args : List String) : IO UInt32 := do
  let path :: _ := args | IO.eprintln "要一個輸入檔"; return 1
  let text ← IO.FS.readFile path
  match Json.parse text >>= fun j => j.getObjValAs? (List Case) "cases" with
  | .error e => IO.eprintln e; return 1
  | .ok cases =>
    IO.println (Json.mkObj [("results", Json.arr (cases.map run).toArray)]).compress
    return 0
