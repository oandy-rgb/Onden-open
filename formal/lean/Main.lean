/-
差分測試用的執行檔：讀一份 JSON（一組操作與送達），照模型一步一步做，輸出每一台最後的檢視。

  lake exe onden-model scenario.json     （或從標準輸入讀）

輸入：
  { "steps": [
      { "op": "create",  "at": "甲", "fields": [["title", "x"]] },
      { "op": "write",   "at": "甲", "unit": "title", "val": "a" },
      { "op": "purge",   "at": "甲" },
      { "op": "dismiss", "at": "乙", "cells": [{ "origin": "丙", "seq": 1, "unit": "title" }] },
      { "op": "deliver", "from": "甲", "to": "乙" } ] }
`dismiss` 的格必須在那一台的救回清單裡（`recover` 在這一列加的東西相同）。
前提不成立（例如對已存在的列 `create`）時輸出 `{"error": ...}`、結束碼 1。

輸出（每一台，排序、去重）：
  { "devices": { "甲": { "life": 1, "exists": true, "currentGen": 1,
      "heads": { "title": [{ "origin": "甲", "seq": 2, "val": "a" }] },
      "rescue": [...], "pending": [...] } } }
-/
import Lean.Data.Json
import Onden

open Lean (Json)
open Onden

structure World where
  st : List (Node × State) := []
  next : List (Node × Nat) := []

def World.get (w : World) (n : Node) : State := (w.st.lookup n).getD State.empty
def World.seq (w : World) (n : Node) : Nat := (w.next.lookup n).getD 1
def World.set (w : World) (n : Node) (S : State) : World :=
  { w with st := (n, S) :: w.st.filter (·.1 != n) }
def World.bump (w : World) (n : Node) : World :=
  { w with next := (n, w.seq n + 1) :: w.next.filter (·.1 != n) }

/-- 一台做一個本機操作。 -/
def World.localOp (w : World) (n : Node) (mk : State → Dot → State) : World :=
  let S := w.get n
  (w.set n (apply S (mk S ⟨n, w.seq n⟩))).bump n

def str (j : Json) (k : String) : Except String String := j.getObjValAs? String k
def nat (j : Json) (k : String) : Except String Nat := j.getObjValAs? Nat k

def step (w : World) (j : Json) : Except String World := do
  let op ← str j "op"
  match op with
  | "create" =>
    let n ← str j "at"
    let fs ← j.getObjValAs? (List (String × String)) "fields"
    let S := w.get n
    if alive (life S) then throw s!"create：{n} 這一列已經存在"
    if !(fs.map Prod.fst).Nodup then throw "create：欄位重複"
    pure (w.localOp n (fun S d => createN S d fs))
  | "write" =>
    let n ← str j "at"
    let u ← str j "unit"
    let v ← str j "val"
    if !alive (life (w.get n)) then throw s!"write：{n} 這一列不存在"
    pure (w.localOp n (fun S d => writeN S d u v))
  | "purge" =>
    let n ← str j "at"
    if !alive (life (w.get n)) then throw s!"purge：{n} 這一列不存在"
    pure (w.localOp n (fun S d => purgeN S d))
  | "dismiss" | "recover" =>
    let n ← str j "at"
    let refs ← j.getObjValAs? (List Json) "cells"
    let S := w.get n
    let D ← refs.mapM fun r => do
      let o ← str r "origin"
      let s ← nat r "seq"
      let u ← str r "unit"
      match (rescue S).find? (fun c => c.dot == ⟨o, s⟩ && c.unit == u) with
      | some c => pure c
      | none => throw s!"{op}：{o}:{s} 的 {u} 不在 {n} 的救回清單裡"
    pure (w.localOp n (fun _ d => dismissN d D))
  | "deliver" =>
    let src ← str j "from"
    let dst ← str j "to"
    pure (w.set dst (merge (w.get dst) (w.get src)))
  | other => throw s!"不認得的操作：{other}"

def cellLe (a b : Cell) : Bool :=
  a.unit < b.unit || (a.unit == b.unit && (a.dot.origin < b.dot.origin ||
    (a.dot.origin == b.dot.origin && a.dot.seq ≤ b.dot.seq)))

def tidy (cs : List Cell) : List Cell := (cs.eraseDups).mergeSort cellLe

def cellJson (c : Cell) : Json :=
  Json.mkObj [("origin", c.dot.origin), ("seq", c.dot.seq), ("unit", c.unit), ("gen", c.gen),
    ("val", c.val)]

def headJson (c : Cell) : Json :=
  Json.mkObj [("origin", c.dot.origin), ("seq", c.dot.seq), ("val", c.val)]

def viewJson (S : State) : Json :=
  let units := ((norm S).cells.map (·.unit)).eraseDups.mergeSort (· ≤ ·)
  let hs := units.filterMap fun u =>
    let h := tidy (heads S u)
    if h.isEmpty then none else some (u, Json.arr (h.map headJson).toArray)
  Json.mkObj [
    ("life", life S),
    ("exists", decide (existsNow S)),
    ("currentGen", currentGen S),
    ("heads", Json.mkObj hs),
    ("rescue", Json.arr ((tidy (rescue S)).map cellJson).toArray),
    ("pending", Json.arr ((tidy (pending S)).map cellJson).toArray)]

def run (input : String) : Except String Json := do
  let j ← Json.parse input
  let steps ← j.getObjValAs? (List Json) "steps"
  let w ← steps.foldlM step {}
  let names := (w.st.map Prod.fst).eraseDups.mergeSort (· ≤ ·)
  pure (Json.mkObj [("devices", Json.mkObj (names.map fun n => (n, viewJson (w.get n))))])

partial def readAll (h : IO.FS.Stream) (acc : String) : IO String := do
  let l ← h.getLine
  if l.isEmpty then pure acc else readAll h (acc ++ l)

def main (args : List String) : IO UInt32 := do
  let input ← match args with
    | [path] => IO.FS.readFile path
    | _ => do readAll (← IO.getStdin) ""
  match run input with
  | .ok out => IO.println out.compress; pure 0
  | .error e => IO.println (Json.mkObj [("error", e)]).compress; pure 1
