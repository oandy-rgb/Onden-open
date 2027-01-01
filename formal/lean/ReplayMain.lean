/-
重播模型（`Onden/Replay.lean`）的執行檔，給和產品程式對拍用（packages/backend/src/test/replayModel.lean.test.ts）。

  lake exe onden-replay   （從標準輸入讀）

輸入：{ "cases": [ { "base": [碼元…], "edits": [ { "key": [來源, 序號, 版本], "parents": [[…]], "ops": [[pos, del, [碼元…]]] } ] } ] }
輸出：{ "texts": [ 每一組的碼元陣列；放不下或父代不在就是 null ] }
-/
import Lean.Data.Json
import Onden.Replay
open Lean Onden.Replay

def keyOfJson (j : Json) : Except String Key := do
  match ← fromJson? (α := List Nat) j with
  | [a, b, c] => pure (a, b, c)
  | _ => throw "key"

def opOfJson (j : Json) : Except String Op := do
  match ← fromJson? (α := List Json) j with
  | [p, d, i] => pure ⟨← fromJson? p, ← fromJson? d, ← fromJson? i⟩
  | _ => throw "op"

def editOfJson (j : Json) : Except String Edit := do
  pure ⟨← keyOfJson (← j.getObjVal? "key"), ← (← j.getObjValAs? (List Json) "parents").mapM keyOfJson,
    ← (← j.getObjValAs? (List Json) "ops").mapM opOfJson⟩

def caseText (j : Json) : Except String Json := do
  let base ← j.getObjValAs? (List Nat) "base"
  let edits ← (← j.getObjValAs? (List Json) "edits").mapM editOfJson
  pure (match text base edits with | some t => toJson t | none => Json.null)

def run (input : String) : Except String Json := do
  let cases ← (← Json.parse input).getObjValAs? (List Json) "cases"
  pure (Json.mkObj [("texts", Json.arr (← cases.mapM caseText).toArray)])

def main : IO UInt32 := do
  let mut input := ""
  repeat
    let line ← (← IO.getStdin).getLine
    if line.isEmpty then break
    input := input ++ line
  match run input with
  | .ok out => IO.println out.compress; pure 0
  | .error e => IO.eprintln e; pure 1
