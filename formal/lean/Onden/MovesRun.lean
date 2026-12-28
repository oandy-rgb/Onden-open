/-
搬動段落差分測試的執行端（`packages/backend/src/test/leanMovedParagraphs.lean.test.ts`）：

  lake env lean --run Onden/MovesRun.lean cases.json   （先 `lake build`）

輸入 `{ "cases": [ { "base": ["段", …], "sides": [ {"key":"整篇","count":3,"moves":[[0,2]],"pairs":[[0,0]],"time":[[0,7]],"level":[0,2,0],
"sections":[[0,2,2]],"follows":[[1,0]],"cut":[1]} ] } ], "joins": [ { "base":["段"], "held":["段"], "others":[{"moved":[0],"seq":[1,0]}], "units":["段"] } ] }`：
`sides` 照任意順序給（模型和實作一樣照 `key` 排）。`moves` 是 `(底稿, 這一版)`，`pairs` 是沒搬的段落之間的配對（第幾個配第幾個）；
`follows` 是 `(底稿, 這一版)` 裡跟得過去的（同樣的字或只是行不同），`cut` 是「切開的」判斷為真的底稿段落。
輸出每一組各邊（照排過的順序）讀出來的樣子 `reads`、讓完順序排出來的 `order`（排不出來是 null）、每一邊重排後是哪幾段 `laid`
（那一邊合不起來是 null）；`joins` 是每個輸入段落換成什麼。
-/
import Lean.Data.Json
import Onden.ParagraphMoves

open Lean (Json ToJson toJson FromJson fromJson?)
open Onden.ParagraphMerge

structure SideJson where
  key : String
  count : Nat
  moves : List (List Nat)
  pairs : List (List Nat)
  time : List (List Nat)
  level : List Nat
  sections : List (List Nat)
  follows : List (List Nat)
  cut : List Nat
  deriving FromJson

structure Case where
  base : List String
  sides : List SideJson
  deriving FromJson

structure OtherJson where
  moved : List Nat
  seq : List Nat
  deriving FromJson

structure JoinJson where
  base : List String
  held : List String
  others : List OtherJson
  units : List String
  deriving FromJson

def pair (r : List Nat) : Nat × Nat := (r.getD 0 0, r.getD 1 0)

structure RestJson where
  inBase : List Nat
  side : List Nat
  deriving ToJson

structure ReadJson where
  baseOf : List (List Nat)
  rest : List RestJson
  moved : List Nat
  sequence : List Nat
  deriving ToJson

def readJson (r : Read) : ReadJson :=
  ⟨r.baseOf.map fun p => [p.1, p.2], r.rest.map fun x => ⟨x.inBase, x.side⟩, r.moved, r.sequence⟩

def run (c : Case) : Json :=
  let n := c.base.length
  let sides := c.sides.mergeSort fun a b => decide (a.key ≤ b.key)
  let reads := sides.map fun s => readSide n s.count (s.moves.map pair) (s.pairs.map pair)
  let movers : List Mover := (sides.zip reads).map fun (s, r) =>
    ⟨r.sequence, r.moved, fun i => (s.time.find? fun t => t.getD 0 0 == i).map fun t => t.getD 1 0⟩
  let settled := settle movers
  let order := movedOrder n settled
  let movedBy := movedByAll settled
  let lost := movers.mapIdx fun k m => m.moved.filter fun i => loses movers k i
  let sectionsOf := (sides.zip lost).map fun (s, l) =>
    (s.sections.filterMap fun x => if l.contains (x.getD 0 0) then none else some (⟨x.getD 0 0, x.getD 1 0, x.getD 2 0⟩ : Section))
  let laid := order.map fun o =>
    (sides.zip reads).mapIdx fun k (s, r) =>
      let kept := (settled[k]?).map Mover.moved |>.getD []
      let l := lost.getD k []
      let elsewhere := putElsewhere movedBy ⟨r.sequence, kept, fun _ => none⟩ l o
      let moved := kept ++ l.filter fun i => decide (i ∉ elsewhere)
      laidOut { r := { r with moved }, follows := fun i j => s.follows.contains [i, j], isCut := fun i _ => s.cut.contains i,
                level := fun j => s.level.getD j 0, sections := (sectionsOf.eraseIdx k).flatten } s.count movedBy o
  Json.mkObj
    [("reads", toJson (reads.map readJson)),
     ("order", toJson order),
     ("viaKeys", toJson (orderFor n (c.sides.map fun s =>
        let r := readSide n s.count (s.moves.map pair) (s.pairs.map pair)
        (s.key, ⟨r.sequence, r.moved, fun i => (s.time.find? fun t => t.getD 0 0 == i).map fun t => t.getD 1 0⟩)))),
     ("laid", toJson laid)]

def join (j : JoinJson) : Json :=
  toJson (j.units.map (undoJoin j.base j.held (j.others.map fun o => (o.moved, o.seq))))

def main (args : List String) : IO UInt32 := do
  let path :: _ := args | IO.eprintln "要一個輸入檔"; return 1
  let text ← IO.FS.readFile path
  match (do let j ← Json.parse text; pure (← j.getObjValAs? (List Case) "cases", ← j.getObjValAs? (List JoinJson) "joins")) with
  | .error e => IO.eprintln e; return 1
  | .ok (cases, joins) =>
    IO.println (Json.mkObj [("results", Json.arr (cases.map run).toArray), ("joins", Json.arr (joins.map join).toArray)]).compress
    return 0
