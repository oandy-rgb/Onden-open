/-
重播引擎的模型：照 `packages/markdown/src/replay`（`walker.ts`、`sequence.ts`），一個 UTF-16 碼元一格（README「重播」）。
產品把連在一起、狀態相同的字併成一段（run）、再分塊（chunk）；模型沒有這兩層，一格一格排。搬移、代理對（surrogate）的拒絕、
工作量上限、視窗前移（`replica.ts`）不在模型裡。
-/
namespace Onden.Replay

/-- 一筆修改的身分（來源、序號、第幾個版本）；產品的 `Identity`。來源換成保留先後的號碼。 -/
abbrev Key := Nat × Nat × Nat

/-- 字典序（`compareIdentity`）。 -/
def klt (a b : Key) : Bool :=
  decide (a.1 < b.1 ∨ (a.1 = b.1 ∧ (a.2.1 < b.2.1 ∨ (a.2.1 = b.2.1 ∧ a.2.2 < b.2.2))))

/-- `EditOp`：在 `pos` 拿掉 `del` 個、再插入 `ins`。 -/
structure Op where
  pos : Nat
  del : Nat
  ins : List Nat
  deriving Repr, DecidableEq

structure Edit where
  key : Key
  parents : List Key
  ops : List Op
  deriving Repr, DecidableEq

/-- 一個字。`state`：`-1` 在目前看的版本裡還沒插入、`0` 看得到、`n` 被刪了 n 次。`deleted`：整段歷史裡有人刪過（結果裡沒有它）。 -/
structure Item where
  id : Nat
  ch : Nat
  ol : Option Nat
  orr : Option Nat
  state : Int
  deleted : Bool
  deriving Repr, DecidableEq

/-- 做過的一筆：它插了哪些字、刪了哪些字（`done`）。 -/
structure Rec where
  key : Key
  parents : List Key
  inserted : List Nat
  deleted : List Nat
  deriving Repr

structure Walker where
  items : List Item
  next : Nat
  /-- 新的在前。 -/
  done : List Rec
  current : List Key

/-- 一個版本的全部祖先（含自己）。父代一定比子代早做，所以從新到舊走一次就夠。 -/
def closure (done : List Rec) (v : List Key) : List Key :=
  done.foldl (fun s r => if s.contains r.key then r.parents ++ s else s) v

/-- 從版本 `a` 換到版本 `b`，這個字的 `state` 要加多少（`difference` 加 `shift`）。 -/
def delta (done : List Rec) (a b : List Key) (id : Nat) : Int :=
  done.foldl (fun n r =>
    n + ((if b.contains r.key then 1 else 0) - (if a.contains r.key then 1 else 0))
      * ((r.inserted.count id + r.deleted.count id : Nat) : Int)) 0

def switchTo (w : Walker) (v : List Key) : List Item :=
  let a := closure w.done w.current
  let b := closure w.done v
  w.items.map fun it => { it with state := it.state + delta w.done a b it.id }

/-- 第 `pos` 個看得到的字之後切開（`seek`）。 -/
def seek : Nat → List Item → Option (List Item × List Item)
  | 0, l => some ([], l)
  | _ + 1, [] => none
  | n + 1, x :: l =>
    match seek (if x.state = 0 then n else n + 1) l with
    | some (pre, suf) => some (x :: pre, suf)
    | none => none

/-- 第一個看得到的字刪一次（`toVisible`、`setState(run, 1)`、`remove`）。 -/
def killFirst : List Item → Option (List Item × Nat)
  | [] => none
  | x :: l =>
    if x.state = 0 then some ({ x with state := 1, deleted := true } :: l, x.id)
    else match killFirst l with
      | some (l', i) => some (x :: l', i)
      | none => none

def removeAt (pos : Nat) (l : List Item) : Option (List Item × Nat) :=
  match seek pos l with
  | some (pre, suf) =>
    match killFirst suf with
    | some (suf', i) => some (pre ++ suf', i)
    | none => none
  | none => none

def remove (pos : Nat) : Nat → List Item → Option (List Item × List Nat)
  | 0, l => some (l, [])
  | n + 1, l =>
    match removeAt pos l with
    | some (l', i) =>
      match remove pos n l' with
      | some (l'', is) => some (l'', i :: is)
      | none => none
    | none => none

/-- 字在整份裡的位置；沒有原點時用 `none`（左邊 `-1`、右邊＝長度）。 -/
def posOf (l : List Item) (none_ : Int) : Option Nat → Int
  | none => none_
  | some i => (l.findIdx (fun x => x.id == i) : Nat)

/-- `integrate`：從插入點往右，跳過幾個「還沒插入」的字。`before k`：新的字排在號碼 `k` 那個字前面嗎。 -/
def scan (L : List Item) (left right : Int) (before : Nat → Bool) : List Item → Nat → Nat → Bool → Nat
  | [], _, best, _ => best
  | x :: rest, seen, best, skipping =>
    if x.state ≠ -1 then best
    else
      let tl := posOf L (-1) x.ol
      if tl < left then best
      else
        let tr := posOf L L.length x.orr
        if tl = left ∧ tr = right ∧ before x.id = true then best
        else
          let skipping' := if tl = left then decide (tr < right) else skipping
          scan L left right before rest (seen + 1) (if skipping' then best else seen + 1) skipping'

/-- 一段打的字：號碼連續，左原點接前一個字，右原點全段相同。 -/
def run (first : Nat) (ol orr : Option Nat) (state : Int) : List Nat → List Item
  | [] => []
  | c :: cs => ⟨first, c, ol, orr, state, false⟩ :: run (first + 1) (some first) orr state cs

/-- 這個字是哪一筆打的；正在做的那一筆還沒記進 `done`。 -/
def keyOf (done : List Rec) (cur : Key) (id : Nat) : Key :=
  match done.find? (fun r => r.inserted.contains id) with
  | some r => r.key
  | none => cur

/-- 插入 `cs`（號碼從 `next` 起）到第 `pos` 個看得到的字之後。 -/
def insertAt (done : List Rec) (cur : Key) (next pos : Nat) (cs : List Nat) (l : List Item) : Option (List Item) :=
  match seek pos l with
  | some (pre, suf) =>
    let ol := (pre.getLast?).map (·.id)
    let orr := (suf.find? (fun x => decide (x.state ≠ -1))).map (·.id)
    let before := fun other =>
      let k := keyOf done cur other
      klt cur k || (cur == k && decide (next < other))
    let n := scan l (posOf l (-1) ol) (posOf l l.length orr) before suf 0 0 false
    some (pre ++ suf.take n ++ run next ol orr 0 cs ++ suf.drop n)
  | none => none

/-- 一筆修改裡的各項；`offset`：前面幾項讓位置移了多少。 -/
def applyOps (done : List Rec) (cur : Key) :
    List Op → Int → List Item → Nat → List Nat → List Nat → Option (List Item × Nat × List Nat × List Nat)
  | [], _, l, next, ins, del => some (l, next, ins, del)
  | op :: ops, off, l, next, ins, del =>
    let at_ := ((op.pos : Int) + off).toNat
    match remove at_ op.del l with
    | none => none
    | some (l₁, gone) =>
      match (if op.ins = [] then some l₁ else insertAt done cur next at_ op.ins l₁) with
      | none => none
      | some l₂ =>
        applyOps done cur ops (off + op.ins.length - op.del) l₂ (next + op.ins.length)
          (ins ++ List.range' next op.ins.length) (del ++ gone)

/-- `Walker.add`。父代不在這裡、或位置放不下：`none`。 -/
def add (w : Walker) (e : Edit) : Option Walker :=
  if e.parents.all (fun p => w.done.any (fun r => r.key == p)) then
    match applyOps w.done e.key e.ops 0 (switchTo w e.parents) w.next [] [] with
    | some (items, next, ins, del) =>
      some ⟨items, next, ⟨e.key, e.parents, ins, del⟩ :: w.done, [e.key]⟩
    | none => none
  else none

def runAll : Walker → List Edit → Option Walker
  | w, [] => some w
  | w, e :: es =>
    match add w e with
    | some w' => runAll w' es
    | none => none

/-- 底稿：第 `i` 個字的號碼是 `i`。 -/
def baseItems : Nat → List Nat → List Item
  | _, [] => []
  | i, c :: cs => ⟨i, c, none, none, 0, false⟩ :: baseItems (i + 1) cs

def start (base : List Nat) : Walker := ⟨baseItems 0 base, base.length, [], []⟩

/-- 結果裡的字。 -/
def visible (l : List Item) : List Nat := (l.filter (fun x => !x.deleted)).map (·.ch)

def text (base : List Nat) (es : List Edit) : Option (List Nat) :=
  (runAll (start base) es).map (fun w => visible w.items)

end Onden.Replay
