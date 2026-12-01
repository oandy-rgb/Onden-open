// 交換層的抽象模型：三台裝置、兩列（R 是一則筆記，欄位 f 與 ref；P 是 ref 指向的那一列），
// 動作＝建立／改欄位／永久刪除／同 id 重建／移出、移回讀者範圍／逐筆送達（任何順序、可遺失）／一包（每個來源連續）／快照加入。
// 性質與出處：docs/architecture/proposals/sync-exchange-properties-2026-12-01.md（XS*、XE* 編號相同）。
// 這是規格，不是程式：每台的「顯示」是它握有的寫入集合的函式；變體（常數）只改「刪除帶的看過」怎麼說、輸的值是否還算看過、收件端是否自己清空外鍵、快照怎麼記進度。
// 跑法（工具不進 repo，見文件第 5 節）：quint verify --backend=tlc --invariant=Safety --step=step --init=init exchange_design.qnt
module exchange {
  // ── 變體 ──────────────────────────────────────────────────────────────────────────────
  /** true：永久刪除記「刪的人握有每個單位的哪些寫入」（逐單位）；false：整列每個來源一個最大號碼（#2212 的現狀）。 */
  const SEEN_PER_UNIT: bool
  /** true：被刪除結束的寫入仍算「看過」它之前的寫入（因果脈絡）；false：結束的寫入整個不見，連它看過的也不算了（核心現在的做法）。 */
  const ENDED_KEEPS_CONTEXT: bool
  /** true：收件端讀不到 ref 指的那一列時，自己蓋一筆空值（#2157 的錯）；false：id 原樣存、讀時解析（業主的甲）。 */
  const CLEAR_MISSING_REF: bool
  /** true：快照把送件端的進度整份抄過去，即使有範圍外的寫入沒帶（README「擴大範圍時…不會補送」）；false：和一包一樣停在第一筆被扣下的寫入之前。 */
  const SNAPSHOT_COPIES_HAVE: bool
  /** 全部寫入的上限（窮舉的大小）。 */
  const MAXW: int
  /** 裝置數。 */
  const NODE_COUNT: int
  /** true：讀者範圍與外鍵那一半（兩列、移出移回範圍、一包、快照，逐筆送達關掉）；false：刪除與重建那一半（一列，只有逐筆送達：任何順序、可遺失）。 */
  const WITH_SCOPE: bool

  pure val NODES = 1.to(NODE_COUNT)
  pure val ROWS = if (WITH_SCOPE) Set("R", "P") else Set("R")
  pure val FIELDS = Set("f", "ref")
  pure val REF_TO_P = 1
  pure val REF_EMPTY = 0

  type Dot = (int, int)
  type UDot = (int, int, str)
  /** 一筆寫入。unit "*"＝建立（kind make，帶它設的欄位）或永久刪除（kind purge）；其他＝一個欄位。 */
  type W = {
    o: int, s: int, t: int, row: str, unit: str, kind: str, v: int,
    fields: Set[str],
    saw: Set[Dot],
    /** 刪除：刪的人握有的每個單位的寫入（逐單位、含它們看過的）；建立：蓋過的刪除帶來的（往下傳）。 */
    seen: Set[UDot],
    /** 同一件事，寫成每個來源一個最大號碼。 */
    seenMax: Set[Dot],
  }
  /** 一個欄位上的一格：欄位自己的寫入，或跟著建立的值（cv）。 */
  type C = { o: int, s: int, t: int, v: int, saw: Set[Dot], cv: bool, kind: str }

  var held: int -> Set[W]
  var seq: int -> int
  var have: int -> (int -> int)
  var scope: int -> Set[str]
  var written: Set[W]
  var narrowed: bool
  var widened: bool

  // ── 視圖 ──────────────────────────────────────────────────────────────────────────────
  pure def dotOf(w: W): Dot = (w.o, w.s)
  pure def cdot(x: C): Dot = (x.o, x.s)
  pure def maxOf(xs: Set[int]): int = xs.fold(0, (a, b) => if (b > a) b else a)
  pure def later(a: C, b: C): bool = a.t > b.t or (a.t == b.t and a.o > b.o)

  pure def stars(h: Set[W], r: str): Set[W] = h.filter(w => w.row == r and w.unit == "*")
  pure def starHeads(h: Set[W], r: str): Set[W] =
    stars(h, r).filter(w => not(stars(h, r).exists(x => x.saw.contains(dotOf(w)))))
  pure def starWinner(h: Set[W], r: str): Set[W] =
    starHeads(h, r).filter(w => starHeads(h, r).forall(x => x == w or w.t > x.t or (w.t == x.t and w.o > x.o)))
  pure def live(h: Set[W], r: str): bool = starWinner(h, r).exists(w => w.kind == "make")

  pure def cvValue(w: W, u: str): int = if (u == "ref") REF_TO_P else w.o * 10 + w.s
  /** 一個欄位所有的格：自己的寫入，加上握有的每個建立給的值（不管那個建立還是不是頭）。 */
  pure def cells(h: Set[W], r: str, u: str): Set[C] =
    h.filter(w => w.row == r and w.unit == u).map(w => { o: w.o, s: w.s, t: w.t, v: w.v, saw: w.saw, cv: false, kind: w.kind })
     .union(stars(h, r).filter(w => w.kind == "make" and w.fields.contains(u))
       .map(w => { o: w.o, s: w.s, t: w.t, v: cvValue(w, u), saw: Set(), cv: true, kind: "make" }))
  /** 跟著建立的值只在那個建立還是 `*` 的頭時算數（store.ts `derived`）。 */
  pure def alive(h: Set[W], r: str, x: C): bool = not(x.cv) or starHeads(h, r).exists(w => dotOf(w) == cdot(x))

  /** 這一列活著的建立帶著的「刪的人看過的」：逐單位的版本與每來源最大號碼的版本。 */
  pure def carriedSeen(h: Set[W], r: str): Set[UDot] =
    starHeads(h, r).filter(w => w.kind == "make").map(w => w.seen).flatten()
  pure def carriedMax(h: Set[W], r: str, o: int): int =
    maxOf(starHeads(h, r).filter(w => w.kind == "make").map(w => w.seenMax).flatten().filter(d => d._1 == o).map(d => d._2))
  pure def hasCarried(h: Set[W], r: str): bool =
    starHeads(h, r).exists(w => w.kind == "make" and (w.seen.size() > 0 or w.seenMax.size() > 0))

  /** 被刪除結束（README「刪除之後再建立」），照變體說的「看過」。現狀不結束跟著建立的值（droppedBySeen 只看欄位自己的寫入）。 */
  pure def ended(h: Set[W], r: str, u: str, x: C): bool =
    if (SEEN_PER_UNIT) carriedSeen(h, r).contains((x.o, x.s, u))
    else hasCarried(h, r) and not(x.cv) and x.s <= carriedMax(h, r, x.o)
  /** 真的被刪的人看過（逐單位、從紀錄來，和變體無關）：判斷「沒有東西無聲消失」用的答案。 */
  pure def endedTruth(h: Set[W], r: str, u: str, x: C): bool = carriedSeen(h, r).contains((x.o, x.s, u))

  pure def coveredBy(h: Set[W], r: str, u: str, x: C, includeEnded: bool): bool =
    cells(h, r, u).exists(y => y.saw.contains(cdot(x)) and (includeEnded or not(ended(h, r, u, y))))
  pure def covered(h: Set[W], r: str, u: str, x: C): bool = coveredBy(h, r, u, x, ENDED_KEEPS_CONTEXT)

  pure def heads(h: Set[W], r: str, u: str): Set[C] =
    cells(h, r, u).filter(x => alive(h, r, x) and not(ended(h, r, u, x)) and not(covered(h, r, u, x)))
  pure def winners(h: Set[W], r: str, u: str): Set[C] =
    heads(h, r, u).filter(x => heads(h, r, u).forall(y => y == x or later(x, y)))

  /** 一個欄位寫入的 saw：寫的人握有的頭，和它們看過的（每個單位自己的）。 */
  pure def sawOf(h: Set[W], r: str, u: str): Set[Dot] =
    heads(h, r, u).map(x => Set(cdot(x)).union(x.saw)).flatten()
  /** 刪的人握有的：每個欄位的頭與它們看過的，逐單位；加上這一列活著的建立已經帶著的。 */
  pure def heldPerUnit(h: Set[W], r: str): Set[UDot] =
    FIELDS.map(u => sawOf(h, r, u).map(d => (d._1, d._2, u))).flatten().union(carriedSeen(h, r))
  /** 同一件事的每來源最大號碼（store.ts `seenOfRow`：`*` 與每個欄位的頭，和它們的 saw）。 */
  pure def heldMax(h: Set[W], r: str): Set[Dot] = {
    val ds = FIELDS.map(u => sawOf(h, r, u)).flatten()
      .union(starHeads(h, r).map(w => Set(dotOf(w)).union(w.saw)).flatten())
      .union(starHeads(h, r).filter(w => w.kind == "make").map(w => w.seenMax).flatten())
    ds.map(d => d._1).map(o => (o, maxOf(ds.filter(e => e._1 == o).map(e => e._2))))
  }

  /** ref 讀出來是什麼（讀時解析）：指向的列在這台、讀得到、活著才顯示，否則只是「讀不到」；存下的 id 不變。 */
  def resolves(n: int): bool =
    live(held.get(n), "P") and scope.get(n).contains("P")

  // ── 動作 ──────────────────────────────────────────────────────────────────────────────
  def clock(n: int): int = maxOf(held.get(n).map(w => w.t)) + 1

  action write(n: int, w: W): bool = all {
    held' = held.set(n, held.get(n).union(Set(w))),
    seq' = seq.set(n, seq.get(n) + 1),
    have' = have.set(n, have.get(n).set(n, w.s)),
    written' = written.union(Set(w)),
    scope' = scope, narrowed' = narrowed, widened' = widened,
  }
  def budget: bool = written.size() < MAXW

  /** 建立，或以同一個 id 重建（蓋過握有的 `*` 的頭；帶著它們說的「刪的人看過的」）。 */
  action make(n: int, r: str): bool = {
    val h = held.get(n)
    all {
      budget, scope.get(n).contains(r), not(live(h, r)),
      write(n, { o: n, s: seq.get(n), t: clock(n), row: r, unit: "*", kind: "make", v: 0,
        fields: if (r == "R") FIELDS else Set(),
        saw: starHeads(h, r).map(w => Set(dotOf(w)).union(w.saw)).flatten(),
        seen: carriedSeen(h, r).union(starHeads(h, r).filter(w => w.kind == "purge").map(w => w.seen).flatten()),
        seenMax: starHeads(h, r).map(w => w.seenMax).flatten() }),
    }
  }
  action setField(n: int, u: str): bool = {
    val h = held.get(n)
    all {
      budget, live(h, "R"),
      write(n, { o: n, s: seq.get(n), t: clock(n), row: "R", unit: u, kind: "set",
        v: if (u == "ref") REF_TO_P else n * 10 + seq.get(n),
        fields: Set(), saw: sawOf(h, "R", u), seen: Set(), seenMax: Set() }),
    }
  }
  action purge(n: int, r: str): bool = {
    val h = held.get(n)
    all {
      budget, live(h, r),
      write(n, { o: n, s: seq.get(n), t: clock(n), row: r, unit: "*", kind: "purge", v: 0, fields: Set(),
        saw: starHeads(h, r).map(w => Set(dotOf(w)).union(w.saw)).flatten(),
        seen: heldPerUnit(h, r), seenMax: heldMax(h, r) }),
    }
  }
  /** 對照用（CLEAR_MISSING_REF）：讀不到 P 的那台把 ref 清成空值，蓋一筆自己的新標記，saw 是空的。 */
  action clearRef(n: int): bool = {
    val h = held.get(n)
    all {
      CLEAR_MISSING_REF, budget, live(h, "R"), not(resolves(n)),
      winners(h, "R", "ref").exists(x => x.v == REF_TO_P),
      write(n, { o: n, s: seq.get(n), t: clock(n), row: "R", unit: "ref", kind: "clear", v: REF_EMPTY,
        fields: Set(), saw: Set(), seen: Set(), seenMax: Set() }),
    }
  }

  action unchangedExceptHeld(h2: int -> Set[W], have2: int -> (int -> int)): bool = all {
    held' = h2, have' = have2, seq' = seq, written' = written, scope' = scope, narrowed' = narrowed, widened' = widened,
  }
  /** 一則訊息帶一筆寫入：任何順序、可遺失、可重複；不推進「已有到哪裡」（轉送超過進度的寫入）。 */
  action deliverOne(a: int, b: int, w: W): bool = all {
    held.get(a).contains(w), scope.get(b).contains(w.row), not(held.get(b).contains(w)),
    unchangedExceptHeld(held.set(b, held.get(b).union(Set(w))), have),
  }
  /** 一包：每個來源送 (have_b, have_a] 之間、b 讀得到的；b 的進度停在第一筆被扣下的之前（README「讀者範圍外的寫入」I5）。 */
  def bundleHave(a: int, b: int, stopAtWithheld: bool): int -> int = NODES.mapBy(o => {
    val span = held.get(a).filter(w => w.o == o and w.s > have.get(b).get(o) and w.s <= have.get(a).get(o))
    val withheld = span.filter(w => not(scope.get(b).contains(w.row)))
    val upTo = if (withheld.size() == 0 or not(stopAtWithheld)) have.get(a).get(o)
               else withheld.fold(have.get(a).get(o), (m, w) => if (w.s - 1 < m) w.s - 1 else m)
    if (upTo > have.get(b).get(o)) upTo else have.get(b).get(o)
  })
  def sendable(a: int, b: int): Set[W] =
    held.get(a).filter(w => scope.get(b).contains(w.row) and w.s <= have.get(a).get(w.o))
  action bundle(a: int, b: int): bool = all {
    not(sendable(a, b).subseteq(held.get(b))) or bundleHave(a, b, true) != have.get(b),
    unchangedExceptHeld(held.set(b, held.get(b).union(sendable(a, b))), have.set(b, bundleHave(a, b, true))),
  }
  /** 快照加入：同一組寫入（同一個讀者範圍）；進度照變體記。 */
  action snapshot(a: int, b: int): bool = all {
    not(sendable(a, b).subseteq(held.get(b))) or bundleHave(a, b, not(SNAPSHOT_COPIES_HAVE)) != have.get(b),
    unchangedExceptHeld(held.set(b, held.get(b).union(sendable(a, b))), have.set(b, bundleHave(a, b, not(SNAPSHOT_COPIES_HAVE)))),
  }
  /** 最後一台被移出 P 所在的空間，之後可以再移回來（各一次）。 */
  action narrow: bool = all {
    WITH_SCOPE, not(narrowed), scope' = scope.set(NODE_COUNT, Set("R")), narrowed' = true,
    held' = held, seq' = seq, have' = have, written' = written, widened' = widened,
  }
  action widen: bool = all {
    narrowed, not(widened), scope' = scope.set(NODE_COUNT, ROWS), widened' = true,
    held' = held, seq' = seq, have' = have, written' = written, narrowed' = narrowed,
  }

  action deliverAny(a: int, b: int): bool = {
    nondet w = held.get(a).oneOf()
    deliverOne(a, b, w)
  }

  action init: bool = all {
    held' = NODES.mapBy(n => Set()), seq' = NODES.mapBy(n => 1),
    have' = NODES.mapBy(n => NODES.mapBy(o => 0)), scope' = NODES.mapBy(n => ROWS),
    written' = Set(), narrowed' = false, widened' = false,
  }
  action step: bool = {
    nondet n = NODES.oneOf()
    nondet m = NODES.oneOf()
    nondet r = ROWS.oneOf()
    nondet u = FIELDS.oneOf()
    any {
      make(n, r), setField(n, u), purge(n, r), clearRef(n), narrow, widen,
      all { WITH_SCOPE, n != m, bundle(n, m) }, all { WITH_SCOPE, n != m, snapshot(n, m) },
      all { not(WITH_SCOPE), n != m, held.get(n).size() > 0, deliverAny(n, m) },
    }
  }

  // ── 性質（編號同文件） ──────────────────────────────────────────────────────────────────
  /** XS3 沒有東西無聲消失：活著的列的每一格，是頭、被看過它的寫入取代、或真的被刪的人看過（逐單位，從紀錄）。 */
  val XS3_noSilentLoss: bool = NODES.forall(n => ROWS.forall(r => FIELDS.forall(u => {
    val h = held.get(n)
    live(h, r) implies cells(h, r, u).forall(x =>
      not(alive(h, r, x)) or heads(h, r, u).contains(x) or coveredBy(h, r, u, x, true) or endedTruth(h, r, u, x))
  })))
  /** XS4 取代過的不回來：顯示的頭不是任何握有的寫入看過的，也不是刪的人看過的。 */
  val XS4_noResurrection: bool = NODES.forall(n => ROWS.forall(r => FIELDS.forall(u => {
    val h = held.get(n)
    live(h, r) implies heads(h, r, u).forall(x => not(coveredBy(h, r, u, x, true)) and not(endedTruth(h, r, u, x)))
  })))
  /** XS1 讀者範圍：送到一台的寫入都在它（送的那一刻的）範圍裡；範圍縮小後不再收到範圍外的。 */
  val XS1_scope: bool = true // 由動作保證（deliverOne、bundle、snapshot 都先過濾）；寫成性質見 XS2
  /** XS2 進度不越過沒拿到的：一台說「某來源我連續有到 k」，k 以下、它現在讀得到的每一筆它都有。 */
  val XS2_haveHonest: bool = NODES.forall(n => written.forall(w =>
    (w.s <= have.get(n).get(w.o) and scope.get(n).contains(w.row)) implies held.get(n).contains(w)))
  /** XS5 外鍵欄位存寫的人寫的 id：沒有任何一台把收件端自己清空的值當成頭。 */
  val XS5_refKeepsId: bool = NODES.forall(n => heads(held.get(n), "R", "ref").forall(x => x.kind != "clear"))
  /** XE1 收到同一批（讀得到的部分）就顯示相同：同樣的列是否活著、同樣的頭與勝出值。 */
  val XE1_sameWritesSameView: bool = NODES.forall(a => NODES.forall(b => ROWS.forall(r =>
    (scope.get(a).contains(r) and scope.get(b).contains(r) and
     held.get(a).filter(w => w.row == r) == held.get(b).filter(w => w.row == r)) implies
      (live(held.get(a), r) == live(held.get(b), r) and
       FIELDS.forall(u => heads(held.get(a), r, u) == heads(held.get(b), r, u) and winners(held.get(a), r, u) == winners(held.get(b), r, u))))))
  /** 勝出值只有一個（決勝規則是全序）。 */
  val oneWinner: bool = NODES.forall(n => FIELDS.forall(u => heads(held.get(n), "R", u).size() == 0 or winners(held.get(n), "R", u).size() == 1))

  val Safety: bool = XS3_noSilentLoss and XS4_noResurrection and XS2_haveHonest and XS5_refKeepsId and XE1_sameWritesSameView and oneWinner
}
