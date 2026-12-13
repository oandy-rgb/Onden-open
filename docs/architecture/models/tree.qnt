// 交換層的抽象模型，第三半：筆記的樹——父層與空間、移動、垃圾桶。與 exchange.qnt 的兩半分開（合在一起狀態數跑不完）。
// 兩個空間 S1、S2；三則筆記：a、b 在 S1 頂層，c 在 a 底下（每台從一開始就有，像真引擎窮舉的樹那一半）。
// 動作＝移到同一個空間的另一則底下或頂層、移到另一個空間的頂層、丟進垃圾桶（連同子樹）、從垃圾桶還原（連同上面被丟的與同一次丟的）、逐筆送達（任何順序、可遺失）。
// 性質與出處：docs/architecture/proposals/sync-exchange-properties-2026-12-01.md 第 2d 節（XT* 編號相同）。
// 這是規格，不是程式：每台顯示的樹是它握有的寫入集合的函式。三個檢視照設計寫：
//   4.10 切環（spine/stampedMerge/rules/moveCycle.ts）：有環時，環上最晚、可以退回的移動退回它搬走前的父層；都不能退回就最晚的那一則到頂層。
//   空間（rules/space.ts）：筆記的空間＝切環之後頂層祖先寫下的空間。
//   4.9 垃圾桶（rules/trash.ts）：活的筆記，沿著切環之後顯示的父層往上有被丟進垃圾桶的，就跟著它在垃圾桶裡（和空間讀同一棵樹，#2287）。
// 變體（常數）只改：合併後切不切環、本機移動檢不檢查「不能搬到自己底下」、垃圾桶的檢視開不開。
// 跑法（工具不進 repo，見文件第 5 節）：quint verify --backend=tlc --main=treeDesign --invariant=TreeSafety tree_runs.qnt
module tree {
  // ── 變體 ──────────────────────────────────────────────────────────────────────────────
  /** true：合併後的父層套上 4.10 的切環（設計）；false：照合併後的父層直接顯示（對照）。 */
  const CUT_LOOPS: bool
  /** true：本機移動不准搬到自己或子孫底下（services/nodeTree.ts assertReparent）；false：不檢查（對照）。 */
  const LOCAL_CHECK: bool
  /** true：活的筆記在被丟進垃圾桶的祖先底下時跟著進垃圾桶（4.9 的檢視）；false：只看自己寫下的（對照）。 */
  const TRASH_VIEW: bool
  /** 全部寫入的上限（窮舉的大小；一開始的那一筆不算）。 */
  const MAXW: int
  const NODE_COUNT: int

  pure val NODES = 1.to(NODE_COUNT)
  pure val NOTES = Set("a", "b", "c")
  pure val SPACES = Set("S1", "S2")
  pure val TOP = ""
  /** 從建立就在那裡、沒有被搬過的父層寫入（rules/moveCycle.ts 的 `from` 是 undefined）。 */
  pure val MADE = "-"

  type Dot = (int, int)
  /** 一筆寫入裡的一格：哪則筆記的哪個單位（parent、space、trash）寫成什麼；parent 帶搬走前的父層（from）。 */
  type Cell = { note: str, unit: str, v: str, was: str }
  /** 一筆寫入：一次本機修改（一個標記），可以寫好幾則筆記的好幾個單位；past＝寫的那一刻握有的每一筆（因果脈絡）。 */
  type W = { o: int, s: int, t: int, kind: str, about: str, cells: Set[Cell], past: Set[Dot] }
  type UC = { w: W, c: Cell }

  var held: int -> Set[W]
  var seq: int -> int
  var written: Set[W]

  pure val GENESIS: W = { o: 0, s: 0, t: 0, kind: "make", about: "", past: Set(),
    cells: Set(
      { note: "a", unit: "parent", v: TOP, was: MADE }, { note: "a", unit: "space", v: "S1", was: MADE },
      { note: "b", unit: "parent", v: TOP, was: MADE }, { note: "b", unit: "space", v: "S1", was: MADE },
      { note: "c", unit: "parent", v: "a", was: MADE }, { note: "c", unit: "space", v: "S1", was: MADE }) }

  // ── 視圖 ──────────────────────────────────────────────────────────────────────────────
  pure def dotOf(w: W): Dot = (w.o, w.s)
  pure def maxOf(xs: Set[int]): int = xs.fold(0, (a, b) => if (b > a) b else a)
  pure def laterW(a: W, b: W): bool = a.t > b.t or (a.t == b.t and a.o > b.o)

  pure def ucells(h: Set[W], x: str, u: str): Set[UC] =
    h.map(w => w.cells.filter(c => c.note == x and c.unit == u).map(c => { w: w, c: c })).flatten()
  /** 頭：沒有被同一個單位上、看過它的寫入取代的。 */
  pure def heads(h: Set[W], x: str, u: str): Set[UC] =
    ucells(h, x, u).filter(p => not(ucells(h, x, u).exists(q => q.w.past.contains(dotOf(p.w)))))
  pure def winner(h: Set[W], x: str, u: str): Set[UC] =
    heads(h, x, u).filter(p => heads(h, x, u).forall(q => q == p or laterW(p.w, q.w)))
  pure def valueOr(h: Set[W], x: str, u: str, d: str): str = winner(h, x, u).fold(d, (acc, p) => p.c.v)
  pure def rawParent(h: Set[W], x: str): str = valueOr(h, x, "parent", TOP)
  pure def fromOf(h: Set[W], x: str): str = winner(h, x, "parent").fold(MADE, (acc, p) => p.c.was)
  /** 父層寫入的勝出那一筆的時間（決勝：時間，再來是裝置）。 */
  pure def parentStamp(h: Set[W], x: str): (int, int) = winner(h, x, "parent").fold((0, 0), (acc, p) => (p.w.t, p.w.o))
  pure def stampLater(a: (int, int), b: (int, int)): bool = a._1 > b._1 or (a._1 == b._1 and a._2 > b._2)
  pure def trashWritten(h: Set[W], x: str): bool = valueOr(h, x, "trash", "live") == "del"
  pure def trashDot(h: Set[W], x: str): Set[Dot] = winner(h, x, "trash").filter(p => p.c.v == "del").map(p => dotOf(p.w))

  /** 從 start 沿著 parents 走 1..3 步，會不會走到 target（三則筆記：最長的鏈是 3）。 */
  pure def reaches(parents: str -> str, start: str, target: str): bool =
    1.to(3).fold((start, false), (acc, i) => {
      val cur = acc._1
      if (acc._2 or cur == TOP) acc else (parents.get(cur), acc._2 or cur == target)
    })._2
  pure def onLoop(parents: str -> str): Set[str] = NOTES.filter(x => reaches(parents, parents.get(x), x))

  /** 4.10 切環（照 moveCycle.ts resolveMoveCycles：最多「筆記數＋1」輪）。 */
  pure def cutStep(h: Set[W], st: (str -> str, Set[str])): (str -> str, Set[str]) = {
    val parents = st._1
    val loop = onLoop(parents)
    if (loop.size() == 0) st else {
      val undoable = loop.filter(x => fromOf(h, x) != MADE and not(st._2.contains(x)))
      val pool = if (undoable.size() > 0) undoable else loop
      val pick = pool.filter(x => pool.forall(y => y == x or stampLater(parentStamp(h, x), parentStamp(h, y))))
      pick.fold(st, (acc, x) => (acc._1.set(x, if (undoable.size() > 0) fromOf(h, x) else TOP), acc._2.union(Set(x))))
    }
  }
  /** 合併後的父層，頂層（TOP）也在定義域裡、指向自己，讓每一個查詢都有定義。 */
  pure def rawParents(h: Set[W]): str -> str = NOTES.union(Set(TOP)).mapBy(x => if (x == TOP) TOP else rawParent(h, x))
  pure def shownParents(h: Set[W]): str -> str =
    if (not(CUT_LOOPS)) rawParents(h)
    else 1.to(4).fold((rawParents(h), Set()), (st, i) => cutStep(h, st))._1

  /** 頂層祖先（沿著顯示的父層，最多 3 步）。 */
  pure def topOf(parents: str -> str, x: str): str =
    1.to(3).fold(x, (cur, i) => if (parents.get(cur) == TOP) cur else parents.get(cur))
  pure def spaceOf(h: Set[W], x: str): str = valueOr(h, topOf(shownParents(h), x), "space", "")

  /** 4.9：自己寫下在垃圾桶，或沿著切環之後顯示的父層往上有在垃圾桶的（和空間讀同一棵樹：先切環，再在切好的樹上算垃圾桶與空間）。 */
  pure def shownTrashed(h: Set[W], x: str): bool = {
    val shown = shownParents(h)
    trashWritten(h, x) or (TRASH_VIEW and NOTES.exists(y => y != x and trashWritten(h, y) and reaches(shown, shown.get(x), y)))
  }

  /** x 與合併後的父層（資料庫的 parent_id，本機寫入讀的那一棵）裡在它底下的每一則。 */
  pure def subtree(h: Set[W], x: str): Set[str] = NOTES.filter(y => y == x or reaches(rawParents(h), rawParent(h, y), x))

  // ── 動作 ──────────────────────────────────────────────────────────────────────────────
  def budget: bool = written.size() < MAXW
  action write(n: int, kind: str, about: str, cells: Set[Cell]): bool = {
    val h = held.get(n)
    val w = { o: n, s: seq.get(n), t: maxOf(h.map(x => x.t)) + 1, kind: kind, about: about, cells: cells, past: h.map(x => dotOf(x)) }
    all {
      budget, cells.size() > 0,
      held' = held.set(n, h.union(Set(w))), seq' = seq.set(n, seq.get(n) + 1), written' = written.union(Set(w)),
    }
  }
  /** 移到同一個空間的另一則底下（parent），或頂層（TOP，同一筆也寫下它所在的空間）。 */
  action move(n: int, x: str, p: str): bool = {
    val h = held.get(n)
    all {
      not(shownTrashed(h, x)), p != x, p != rawParent(h, x),
      p == TOP or (not(shownTrashed(h, p)) and spaceOf(h, p) == spaceOf(h, x) and (not(LOCAL_CHECK) or not(subtree(h, x).contains(p)))),
      write(n, "move", x, Set({ note: x, unit: "parent", v: p, was: rawParent(h, x) })
        .union(if (p == TOP) Set({ note: x, unit: "space", v: spaceOf(h, x), was: MADE }) else Set())),
    }
  }
  /** 移到另一個空間的頂層：父層（也寫，即使原本就在頂層）與寫下的空間，同一筆。 */
  action toSpace(n: int, x: str, sp: str): bool = {
    val h = held.get(n)
    all {
      not(shownTrashed(h, x)), sp != spaceOf(h, x),
      write(n, "toSpace", x, Set({ note: x, unit: "parent", v: TOP, was: rawParent(h, x) }, { note: x, unit: "space", v: sp, was: MADE })),
    }
  }
  /** 丟進垃圾桶：它與底下每一則還活著的，同一筆。 */
  action trash(n: int, x: str): bool = {
    val h = held.get(n)
    all {
      not(shownTrashed(h, x)),
      write(n, "trash", x, subtree(h, x).filter(y => not(trashWritten(h, y))).map(y => { note: y, unit: "trash", v: "del", was: MADE })),
    }
  }
  /** 還原（nodeTrash.ts restoreLive）：上面被丟的祖先、它、和同一筆丟的子孫（它自己是被祖先順帶丟的就只有它），同一筆。 */
  action restore(n: int, x: str): bool = {
    val h = held.get(n)
    val raw = rawParents(h)
    val above = NOTES.filter(y => y != x and trashWritten(h, y) and reaches(raw, raw.get(x), y))
    val takenAlong = raw.get(x) != TOP and trashDot(h, raw.get(x)) == trashDot(h, x)
    val together = if (takenAlong) Set() else NOTES.filter(y => y != x and reaches(raw, raw.get(y), x) and trashWritten(h, y) and trashDot(h, y) == trashDot(h, x))
    all {
      trashWritten(h, x),
      write(n, "restore", x, above.union(Set(x)).union(together).map(y => { note: y, unit: "trash", v: "live", was: MADE })),
    }
  }
  /** 一則訊息帶一筆寫入：任何順序、可遺失、可重複。 */
  action deliver(a: int, b: int): bool = {
    nondet w = held.get(a).oneOf()
    all { not(held.get(b).contains(w)), held' = held.set(b, held.get(b).union(Set(w))), seq' = seq, written' = written }
  }

  action init: bool = all { held' = NODES.mapBy(n => Set(GENESIS)), seq' = NODES.mapBy(n => 1), written' = Set() }
  action step: bool = {
    nondet n = NODES.oneOf()
    nondet m = NODES.oneOf()
    nondet x = NOTES.oneOf()
    nondet p = NOTES.union(Set(TOP)).oneOf()
    nondet sp = SPACES.oneOf()
    any { move(n, x, p), toSpace(n, x, sp), trash(n, x), restore(n, x), all { n != m, deliver(n, m) } }
  }

  // ── 性質（編號同文件第 2d 節） ──────────────────────────────────────────────────────────
  /** XT1 沒有迴圈：每台顯示的樹，從每一則往上走都到得了頂層（三則筆記：3 步內）。也是「不丟筆記」：在環上的筆記沒有空間、哪裡都看不到。 */
  val XT1_noLoop: bool = NODES.forall(n => onLoop(shownParents(held.get(n))).size() == 0)
  /** XT2 握有同一批寫入就顯示同一棵樹：父層（切環之後）、每則的空間、哪些在垃圾桶。 */
  val XT2_sameTree: bool = NODES.forall(a => NODES.forall(b => held.get(a) == held.get(b) implies
    (shownParents(held.get(a)) == shownParents(held.get(b)) and
     NOTES.forall(x => spaceOf(held.get(a), x) == spaceOf(held.get(b), x) and shownTrashed(held.get(a), x) == shownTrashed(held.get(b), x)))))
  /** XT3 筆記的空間跟著它的頂層祖先：和顯示的父層同一個空間，而且是一個真的空間。 */
  val XT3_spaceFollowsTop: bool = NODES.forall(n => NOTES.forall(x => {
    val h = held.get(n)
    SPACES.contains(spaceOf(h, x)) and (shownParents(h).get(x) == TOP or spaceOf(h, x) == spaceOf(h, shownParents(h).get(x)))
  }))
  /** XT4 垃圾桶的子樹是完整的：活的筆記，合併後的父層不在垃圾桶（4.9 讀切環之後的樹，所以只在不成環的地方和 XT4b 相同；設計只承諾 XT4b，這一條留給對照三）。 */
  val XT4_trashWhole: bool = NODES.forall(n => NOTES.forall(x => {
    val h = held.get(n)
    (not(shownTrashed(h, x)) and rawParent(h, x) != TOP) implies not(shownTrashed(h, rawParent(h, x)))
  }))
  /** XT4b 同一件事，在切環之後顯示的那一棵樹上：4.9 與空間讀的那一棵（題目 XQ7，#2287）。 */
  val XT4b_trashWholeAfterCut: bool = NODES.forall(n => NOTES.forall(x => {
    val h = held.get(n)
    (not(shownTrashed(h, x)) and shownParents(h).get(x) != TOP) implies not(shownTrashed(h, shownParents(h).get(x)))
  }))
  /** 收齊了：握有的每一筆寫入看過的，這台都握有（送達不照因果順序，所以不一定）。 */
  pure def caughtUp(h: Set[W]): bool = h.forall(w => w.past.forall(d => h.exists(x => dotOf(x) == d)))
  /** XT5 還原有效：一台收齊了、握有的每一筆都在某次還原之前（那次還原看過它們），被還原的那一則就是活的。 */
  val XT5_restoreBringsBack: bool = NODES.forall(n => held.get(n).forall(r =>
    (r.kind == "restore" and caughtUp(held.get(n)) and held.get(n).forall(w => w == r or r.past.contains(dotOf(w)))) implies not(shownTrashed(held.get(n), r.about))))
  /** XT6 切環只動互不知情的移動：一台收齊了、握有的移動都有先後（每兩筆，一筆看過另一筆），顯示的父層就是合併後的父層。 */
  val XT6_cutOnlyConcurrent: bool = NODES.forall(n => {
    val h = held.get(n)
    val moves = h.filter(w => w.cells.exists(c => c.unit == "parent"))
    (caughtUp(h) and moves.forall(a => moves.forall(b => a == b or a.past.contains(dotOf(b)) or b.past.contains(dotOf(a))))) implies shownParents(h) == rawParents(h)
  })

  val TreeSafety: bool = XT1_noLoop and XT2_sameTree and XT3_spaceFollowsTop and XT4b_trashWholeAfterCut and XT5_restoreBringsBack and XT6_cutOnlyConcurrent
}
