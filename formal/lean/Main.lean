/-
差分測試用的執行檔：讀一份 JSON（一組操作與送達），照模型一步一步做，輸出每一台最後的檢視。

  lake exe onden-model scenario.json     （或從標準輸入讀）

輸入：
  { "steps": [
      { "op": "create",  "at": "甲", "fields": [["title", "x"]] },
      { "op": "write",   "at": "甲", "unit": "title", "val": "a" },
      { "op": "writes",  "at": "甲", "fields": [["title", "b"], ["slug", "s"]] },
      { "op": "clear",   "at": "甲", "unit": "title" },
      { "op": "purge",   "at": "甲" },
      { "op": "dismiss", "at": "乙", "cells": [{ "origin": "丙", "seq": 1, "unit": "title" }] },
      { "op": "deliver", "from": "甲", "to": "乙" },
      { "op": "deliverPart", "from": "甲", "to": "乙",
        "items": [{ "origin": "甲", "seq": 2, "unit": "title" }, { "origin": "甲", "seq": 1, "unit": "*" }] },
      { "op": "deliverKept", "from": "甲", "to": "乙", "items": [{ "origin": "甲", "seq": 2, "unit": "title" }] } ] }
`writes` 是一筆交易寫好幾個欄位（同一個號碼好幾格，例如改名；`PStep.writes`、`writesN`），欄位不能重複。
`clear` 清空一個欄位（一筆普通寫入，`deleted`）。`deliverKept` 送挑出的格的**沒有值的副本**（`Sys.deliverKept`，`PStep.kept`）。
清空與沒有值的副本，值都印成 `null`。
`dismiss` 的格必須在那一台的救回清單裡（`recover` 在這一列加的東西相同）。
前提不成立（例如對已存在的列 `create`）時輸出 `{"error": ...}`、結束碼 1。

只送一部分（`deliverPart`）：從來源**收到過的**元素（自己寫下的與收到的，含之後被正規化拿掉的；系統模型的 `R n`）
裡挑 `items` 列的送給目的地，目的地照樣 `merge`。一個 item 是（號碼、欄位）：`unit` 是欄位時送那一格；`"*"` 送那個號碼的生命事件，
連同同一個號碼建立時寫的格（實作把建立的欄位值放在同一個標記裡一起送）；`"*dismissed"` 送那個號碼的「按掉」（`pickItems`）。
`deliver` 送整份狀態，同時把來源收到過的元素都算成目的地收到過（`Sys.deliver`）。
每一步都是 `Onden/Partial.lean` 已證的部分送達系統的一步（本機操作、`PStep.writes`、整份送達、`PStep.part`；`pick_is_part`），
所以性質 1–6 的部分送達版（`partial_*`）對執行檔走過的每一個狀態都成立；之後只把動過的那一台去重（`dedup_same`）。

一次跑很多組（差分測試用，省下每組開一次行程）：輸入 `{ "batch": [ { "steps": [...] }, ... ] }`，
輸出 `{ "results": [ 每一組的輸出或 {"error": ...} ] }`，結束碼 0。

輸出（每一台，排序、去重）：
  { "devices": { "甲": { "life": 1, "exists": true, "currentGen": 1,
      "heads": { "title": [{ "origin": "甲", "seq": 2, "val": "a" }] },
      "rescue": [...], "pending": [...] } } }
-/
import Lean.Data.Json
import Onden

open Lean (Json)
open Onden

/-- 執行時的系統：`Sys`（`System.lean`、`Partial.lean` 的系統模型）加上出現過的裝置（輸出用）。
每一步是 `Partial.lean` 已證的 `PStep` 的一步（`pick_is_part`），之後把動到的那一台去重（`dedup_same`）。 -/
structure World where
  sys : Sys := Sys.init
  nodes : List Node := []

def World.get (w : World) (n : Node) : State := w.sys.st n

/-- 動過的那一台：記下名字，狀態與收到過的去重（元素相同，`dedup_same`）。 -/
def World.touch (w : World) (σ : Sys) (n : Node) : World :=
  { sys := { σ with st := upd σ.st n (dedup (σ.st n)), R := upd σ.R n (dedup (σ.R n)) },
    nodes := if w.nodes.contains n then w.nodes else n :: w.nodes }

/-- 一台做一個本機操作（`Sys.localOp`，新的號碼是 `Sys.newDot`）。 -/
def World.localOp (w : World) (n : Node) (mk : State → Dot → State) : World :=
  w.touch (w.sys.localOp n (mk (w.sys.st n) (w.sys.newDot n))) n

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
    pure (w.localOp n (fun S d => writeN S d u ⟨v, false⟩ false))
  | "writes" =>
    let n ← str j "at"
    let fs ← j.getObjValAs? (List (String × String)) "fields"
    if !alive (life (w.get n)) then throw s!"writes：{n} 這一列不存在"
    if fs.isEmpty then throw "writes：沒有欄位"
    if !(fs.map Prod.fst).Nodup then throw "writes：欄位重複"
    pure (w.localOp n (fun S d => writesN S d (fs.map fun (u, v) => (u, ⟨v, false⟩))))
  | "clear" =>
    let n ← str j "at"
    let u ← str j "unit"
    if !alive (life (w.get n)) then throw s!"clear：{n} 這一列不存在"
    pure (w.localOp n (fun S d => writeN S d u ⟨"", true⟩ false))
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
    pure (w.touch (w.sys.deliver dst src) dst)
  | "deliverPart" =>
    let src ← str j "from"
    let dst ← str j "to"
    let refs ← j.getObjValAs? (List Json) "items"
    let items ← refs.mapM fun r => do
      pure ((⟨← str r "origin", ← nat r "seq"⟩ : Dot), ← str r "unit")
    pure (w.touch (w.sys.deliverPart dst (pickItems items (w.sys.R src))) dst)
  | "deliverKept" =>
    let src ← str j "from"
    let dst ← str j "to"
    let refs ← j.getObjValAs? (List Json) "items"
    let items ← refs.mapM fun r => do
      pure ((⟨← str r "origin", ← nat r "seq"⟩ : Dot), ← str r "unit")
    pure (w.touch (w.sys.deliverKept dst (pickItems items (w.sys.R src))) dst)
  | other => throw s!"不認得的操作：{other}"

def cellLe (a b : Cell) : Bool :=
  a.unit < b.unit || (a.unit == b.unit && (a.dot.origin < b.dot.origin ||
    (a.dot.origin == b.dot.origin && a.dot.seq ≤ b.dot.seq)))

def tidy (cs : List Cell) : List Cell := (cs.eraseDups).mergeSort cellLe

/-- 印出的值：清空（墓碑）印 `null`，沒有值的副本印 `?`。兩者分開印，對拍才分得出「把清空的格做成沒有值的副本」
（實作與參考模型用同樣的兩個字）。 -/
def valOut (c : Cell) : String := if c.deleted then "null" else if c.valueless then "?" else c.val

def cellJson (c : Cell) : Json :=
  Json.mkObj [("origin", c.dot.origin), ("seq", c.dot.seq), ("unit", c.unit), ("gen", c.gen),
    ("val", valOut c)]

def headJson (c : Cell) : Json :=
  Json.mkObj [("origin", c.dot.origin), ("seq", c.dot.seq), ("val", valOut c)]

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

def runOne (j : Json) : Except String Json := do
  let steps ← j.getObjValAs? (List Json) "steps"
  let w ← steps.foldlM step {}
  let names := w.nodes.mergeSort (· ≤ ·)
  pure (Json.mkObj [("devices", Json.mkObj (names.map fun n => (n, viewJson (w.get n))))])

def run (input : String) : Except String Json := do
  let j ← Json.parse input
  match j.getObjValAs? (List Json) "batch" with
  | .ok cases =>
    let one (c : Json) : Json := match runOne c with
      | .ok out => out
      | .error e => Json.mkObj [("error", e)]
    pure (Json.mkObj [("results", Json.arr (cases.map one).toArray)])
  | .error _ => runOne j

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
