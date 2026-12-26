// 區塊、搬移、衝突、引用的模型：照 ../../../block-model.md 寫（註解裡的 M／P／C／F 對到那份文件）。
// 合併（apply）只認字元和位置，不解析 Markdown。文件小、只求讀得懂：查找一律線性掃。
import { blocksOf, type Block } from "./blocks.js";

/** 反向對照用的故意做壞版本；"ok" 是照規則。 */
export type Variant =
  | "ok" | "tieDesc" | "rankByArrival" | "allPlacesShow" | "moveAsCopy" | "noFollow" | "noRankInherit" | "destChases" | "followerAnyRight"
  | "noMaterialize" | "noSeparator" | "touchByPosition" | "detachEager" | "detachStrict" | "followNewParagraph" | "noFollowSeen" | "lateUndel" | "destAfterLeft" | "autoResolve" | "markRewritesSeen" | "nextCountsDeleted" | "markRemoves" | "pasteUndoesAll" | "noteLoserOnly" | "noteHeadsOnly" | "noEndBreak" | "undelNotTouch"
  | "joinBeatsMove" | "noKeepers" | "reviveShared" | "laterByArrival" | "refByPosition" | "refByOpener";

export type Unit =
  | { k: "ins"; id: string; ch: string; left: string | null; right: string | null }
  | { k: "del"; char: string };

export interface Change {
  id: string; agent: string; seq: number; at: number; parents: string[];
  units: Unit[];
  /** P2：這串字元多一個位置。pickup＝「拿起」它們的那筆（剪下貼上時是剪下，拖拉時是自己）。 */
  move?: { chars: string[]; left: string | null; right: string | null; pickup: string; /** P8：範圍後面、到下一塊第一個字之前的換行。 */ ends: string[]; section?: boolean; /** P2b：記成「放在下一個位置前面」時，原本要接在後面的那個位置（存檔只存它和這件事）。 */ behind?: string };
  /** P7：取消這些字元上「這筆看過的」刪除。 */
  undel: string[];
  /** 貼上：undel 只收回這一筆（剪下）的刪除；沒寫＝收回這筆修改看過的所有刪除。 */
  undelOnly?: string;
  resolves: string[];
  /** P3b：寫的人記下「這些換行起的是獨立新段」（可以是前幾筆打的換行）。沒有這欄的舊紀錄一律照「接著寫」。 */
  detached?: string[];
  /** 剪下留給貼上用的範圍（含中間已刪掉的字）。 */
  cut?: string[];
  cutEnds?: string[];
  /** 剪下這個動作自己刪掉的字（貼上只取消這些；解決衝突順手刪的不算）。 */
  cutDeleted?: string[];
  /** 給現在的引擎比對用：對父版本合併文字（含開頭換行）的單位操作。 */
  patch: Array<[number, number, string]>;
}

interface Slot { key: string; char: string; left: string | null; right: string | null; cls: 0 | 1; agent: string; seq: number; rank: Change | null }
interface Char { ch: string; by: string; after: string | null; next: string | null }

/** 兩筆誰較晚（M4）。 */
const cmpKey = (a: Change | null, b: Change | null): number =>
  a === b ? 0 : a === null ? -1 : b === null ? 1 : a.at - b.at || (a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : a.seq - b.seq);

/** 一次搬移生出的位置：copies＝字 → 位置；hidden＝有位置但不在這裡顯示的字。 */
interface Moved { c: Change; copies: Map<string, string>; hidden: Set<string> }

export class State {
  slots: Slot[] = [];
  private byKey = new Map<string, Slot>();
  chars = new Map<string, Char>();
  private charOrder: string[] = [];
  winner = new Map<string, Slot>();
  dels = new Map<string, string[]>();
  undels = new Map<string, Array<{ by: string; only?: string }>>();
  changes = new Map<string, Change>();
  order: Change[] = [];
  anc = new Map<string, Set<string>>();
  /** P3b：記過「獨立新段」的換行 → 記它的那些紀錄。後來的紀錄可以補記前面的換行，所以重放前要先收齊。 */
  detached = new Map<string, string[]>();
  private moves: Array<Moved> = [];
  /** 有人把字打在、或把區塊搬到「這個位置後面」的位置。重放前收齊（和記號一樣）。 */
  private builtOn = new Set<string>();
  private typedAfter = new Map<string, string>();

  /** 接在搬過去的某個位置後面，也就用到了它前面那一串（同一串空行要一起留著，否則字會黏到前一段）。 */
  private buildOn(key: string): void {
    const [ch, move] = key.split("@");
    if (move === undefined) return;
    for (let c: string | undefined = ch; c !== undefined && !this.builtOn.has(`${c}@${move}`); c = this.typedAfter.get(c)) this.builtOn.add(`${c}@${move}`);
  }

  constructor(readonly variant: Variant = "ok") {}

  /** 記下一筆的祖先與它記的記號（不套用內容）。父修改要先到。 */
  note(c: Change): void {
    if (this.anc.has(c.id)) return;
    const a = new Set<string>();
    for (const p of c.parents) {
      const ap = this.anc.get(p);
      if (!ap) throw new Error(`因果順序錯：${c.id} 的父修改 ${p} 還沒到`);
      a.add(p);
      for (const x of ap) a.add(x);
    }
    this.anc.set(c.id, a);
    for (const x of c.detached ?? []) (this.detached.get(x) ?? this.detached.set(x, []).get(x)!).push(c.id);
    for (const u of c.units) if (u.k === "ins" && u.left !== null) {
      this.typedAfter.set(u.id, u.left.split("@")[0]!);
      this.buildOn(u.left);
    }
    if (c.move && c.move.left !== null) this.buildOn(c.move.left);
  }

  begin(c: Change): void {
    this.note(c);
    this.changes.set(c.id, c);
    this.order.push(c);
  }

  apply(c: Change): void {
    this.begin(c);
    // 一筆的刪除與取消刪除要先全部登記，才放它的字：放字時要問「打這個字的人看得到哪些字」（insideRun），
    // 答案只能看修改本身。登記晚了，搬移比這筆先到和後到就會算出不同位置。
    for (const u of c.units) if (u.k === "del") this.unit(c, u);
    if (this.variant !== "lateUndel") this.undo(c, c.undel);
    for (const u of c.units) if (u.k === "ins") this.unit(c, u);
    if (c.move) this.move(c);
    if (this.variant === "lateUndel") this.undo(c, c.undel);
  }

  undo(c: Change, chars: readonly string[]): void {
    for (const ch of chars) (this.undels.get(ch) ?? this.undels.set(ch, []).get(ch)!).push({ by: c.id, only: this.variant === "pasteUndoesAll" ? undefined : c.undelOnly });
  }

  unit(c: Change, u: Unit): void {
    if (u.k === "del") { (this.dels.get(u.char) ?? this.dels.set(u.char, []).get(u.char)!).push(c.id); return; }
    const after = u.left === null ? null : this.byKey.get(u.left)!.char;
    const next = u.right === null ? null : this.byKey.get(u.right)!.char;
    this.chars.set(u.id, { ch: u.ch, by: c.id, after, next });
    this.charOrder.push(u.id);
    // P2：原始位置的先後，繼承它打進去的那個位置（打在搬過去的區塊裡，就跟那次搬移同輩）。
    const rank = u.left === null || this.variant === "noRankInherit" ? null : this.byKey.get(u.left)!.rank;
    const seq = Number(u.id.split(":")[1]);
    this.place({ key: u.id, char: u.id, left: u.left, right: u.right, cls: 0, agent: c.agent, seq, rank });
    for (const m of this.moves) this.follow(u.id, m);
  }

  move(c: Change): void {
    const { chars, right } = c.move!;
    const copies = new Map<string, string>();
    let left = c.move!.left;
    chars.forEach((ch, i) => {
      const key = `${ch}@${c.id}`;
      // cls 1：同一點上，打的字排在搬來的區塊前面（留在原本那一行）。
      this.place({ key, char: ch, left, right, cls: 1, agent: c.agent, seq: c.seq + i, rank: c });
      copies.set(ch, key);
      left = key;
    });
    const m: Moved = { c, copies, hidden: new Set() };
    this.moves.push(m);
    for (const x of this.charOrder) this.follow(x, m);
  }

  /** P3：x 打在被拿起的字後面 → x 在目的地也有一個位置。兩種例外：搬的人拿起時已經看過 x；x 本來就打在目的地。
   *  打 x 的人看過剪下或搬移、而那個字在他畫面上還在原地時，x 也要開位置：
   *  之後到的紀錄（貼上、打在空行上的字）讓那個字改在目的地顯示時，x 才不會被留下來。 */
  private follow(x: string, m: Moved): void {
    if (this.variant === "noFollow" || m.copies.has(x)) return;
    const info = this.chars.get(x)!;
    const pickup = m.c.move!.pickup;
    if (info.after === null || !m.copies.has(info.after)) return;
    // P3b：獨立新段接在拿起範圍的尾端時留在原地；範圍中間的、拖整節的，照樣跟著走。
    // 記號只對「記的人還沒看過的搬移」有效：看過的搬移，他打的時候字就在他看到的地方，回頭改掉會讓後面打的字沒地方接。
    // 例外：打 x 時就看過這次搬移、卻打在原地（走到這裡的都是），新段本來就不在目的地，記號照樣有效。
    const marked = (this.detached.get(x) ?? []).some((d) => this.variant === "markRewritesSeen" || !this.anc.get(d)!.has(m.c.id) || this.anc.get(info.by)!.has(m.c.id));
    const stays = this.variant !== "followNewParagraph" && marked && !m.c.move!.section && !this.insideRun(x, m);
    if (stays && this.variant === "markRemoves") return;
    if (info.by === m.c.id || info.by === pickup) return;
    const own = this.byKey.get(x)!;
    if (this.anc.get(pickup)!.has(info.by) || own.left === m.copies.get(info.after)) return;
    if (this.variant === "noFollowSeen" && this.anc.get(info.by)!.has(pickup)) return;
    const left = m.copies.get(info.after)!;
    // 右原點只在下一個字是「同一個字後面的另一個跟隨者」時用它（保住兩個跟隨者原來的先後）；
    // 其他情形用整串的右原點。用搬來那串裡的字當右原點可能落在左原點之前，到達順序就會改變結果。
    const sibling = info.next !== null && this.chars.get(info.next)!.after === info.after && !m.c.move!.chars.includes(info.next);
    const right = (sibling || this.variant === "followerAnyRight" ? m.copies.get(info.next ?? "") : undefined) ?? m.c.move!.right;
    const key = `${x}@${m.c.id}`;
    // 記號只讓這個位置「不顯示」，位置照樣在：別台可能早就對著它打過字。已經有人接在它後面的，照樣顯示。
    const hidden = (stays || m.hidden.has(info.after)) && !this.builtOn.has(key);
    if (hidden) m.hidden.add(x);
    this.place({ key, char: x, left, right, cls: 0, agent: own.agent, seq: own.seq, rank: m.c }, hidden);
    m.copies.set(x, key);
  }

  /** 打 x 的人當時在它後面看得到的字裡，有沒有這次搬移帶走的（有＝x 在範圍中間，不是尾端）。 */
  private insideRun(x: string, m: Moved): boolean {
    const info = this.chars.get(x)!;
    if (this.variant === "nextCountsDeleted") return info.next !== null && m.c.move!.chars.includes(info.next);
    const from = this.slots.findIndex((s) => s.key === m.copies.get(info.after!));
    const seen = new Set([...this.anc.get(info.by)!, info.by]);
    return this.slots.slice(from + 1).some((s) => m.copies.get(s.char) === s.key && !m.hidden.has(s.char) && this.visibleIn(s.char, seen));
  }

  private visibleIn(ch: string, seen: ReadonlySet<string>): boolean {
    if (!seen.has(this.chars.get(ch)!.by)) return false;
    const undone = (this.undels.get(ch) ?? []).filter((u) => seen.has(u.by));
    return !(this.dels.get(ch) ?? []).some((d) => seen.has(d) && !undone.some((u) => (u.only === undefined ? this.anc.get(u.by)!.has(d) : u.only === d)));
  }

  /** FugueMax 的插入（和 bench/src/proto/engine.ts 同一套：右原點＋(agent, seq) 升冪）。 */
  private place(s: Slot, hidden = false): void {
    const at = (k: string | null, none: number) => (k === null ? none : this.slots.indexOf(this.byKey.get(k)!));
    const left = at(s.left, -1), right = at(s.right, this.slots.length);
    const before = (o: Slot) => {
      const d = s.cls - o.cls || (s.agent < o.agent ? -1 : s.agent > o.agent ? 1 : s.seq - o.seq) || cmpKey(s.rank, o.rank);
      return this.variant === "tieDesc" ? d > 0 : d < 0;
    };
    let dest = left + 1, scanning = false;
    for (let i = left + 1; i < right; i++) {
      const o = this.slots[i]!;
      const ol = at(o.left, -1), or = at(o.right, this.slots.length);
      if (ol < left) break;
      if (ol === left) {
        if (or < right) scanning = true;
        else if (or === right && before(o)) break;
        else scanning = false;
      }
      if (!scanning) dest = i + 1;
    }
    this.slots.splice(dest, 0, s);
    this.byKey.set(s.key, s);
    const w = this.winner.get(s.char);
    const later = this.variant === "rankByArrival" ? s.rank !== null || !w : !w || cmpKey(s.rank, w.rank) > 0;
    if (later && !hidden) this.winner.set(s.char, s);
  }

  /** 每個字元一次（含刪掉的），照顯示位置。 */
  displayOrder(): string[] {
    if (this.variant === "allPlacesShow") return this.slots.map((s) => s.char);
    const own = this.slots.filter((s) => this.winner.get(s.char) === s);
    if (this.variant !== "destChases") return own.map((s) => s.char);
    // 做壞版：搬來的一串不是放在「位置」上，而是追著「目的地左邊那個字」走。兩串互相追就成環，整串掉出畫面。
    const chase = new Map<string, Slot[]>();
    const roots: Slot[] = [];
    let run: Slot[] | null = null, runBy: Change | null = null;
    for (const s of own) {
      const m = s.cls === 1 ? s.rank! : null;
      if (m === null) { roots.push(s); run = null; continue; }
      if (m !== runBy || run === null) {
        const dest = m.move!.left === null ? null : this.byKey.get(m.move!.left)!.char;
        if (dest === null) { roots.push(s); run = null; continue; }
        run = chase.get(dest) ?? chase.set(dest, []).get(dest)!;
        runBy = m;
      }
      run.push(s);
    }
    const out: string[] = [];
    const emit = (s: Slot) => { out.push(s.char); for (const n of chase.get(s.char) ?? []) emit(n); };
    roots.forEach(emit);
    return out;
  }

  /** 合併後的「刪掉了沒」；aside＝衝突畫面要忽略的修改（C3）。 */
  isDeleted(ch: string, aside: (id: string) => boolean = () => false): boolean {
    const undone = (this.undels.get(ch) ?? []).filter((u) => !aside(u.by));
    const carried = this.chars.get(ch)!.ch === "\n" && this.variant !== "joinBeatsMove";
    return (this.dels.get(ch) ?? []).some((d) => !aside(d) && !undone.some((u) => (u.only === undefined ? this.anc.get(u.by)!.has(d) : u.only === d)) && !(carried && this.movedUnseen(ch, d)));
  }

  /** P8：拿起範圍兩端與裡面的換行，沒看到那次搬移的人刪不掉（併段對上搬移時，搬移贏，兩邊都不會黏到不相干的行上）。 */
  private movedUnseen(ch: string, del: string): boolean {
    return this.moves.some(({ c }) => {
      const pickup = c.move!.pickup;
      const kept = c.move!.chars.includes(ch) || (this.variant !== "noEndBreak" && c.move!.ends.includes(ch));
      return kept && c.id !== del && pickup !== del && !this.anc.get(pickup)!.has(del) && !this.anc.get(del)!.has(pickup);
    });
  }

  /** 因為 P8 而沒生效的換行刪除（併段撞上搬移）：畫面上的提示由修改集合現算，不另外存。 */
  keptBreaks(): Array<{ newline: string; by: string[] }> {
    return [...this.dels].flatMap(([ch, dels]) => {
      if (this.chars.get(ch)!.ch !== "\n" || this.isDeleted(ch)) return [];
      const by = dels.filter((d) => this.movedUnseen(ch, d)).sort();
      return by.length > 0 ? [{ newline: ch, by }] : [];
    });
  }

  /** 合併文字的字元（含開頭換行），不套衝突畫面。 */
  mergedChars(): string[] { return this.displayOrder().filter((c) => !this.isDeleted(c)); }
  str(ids: readonly string[]): string { return ids.map((c) => this.chars.get(c)!.ch).join(""); }
}

export function replay(changes: readonly Change[], variant: Variant = "ok"): State {
  const st = new State(variant);
  for (const c of changes) st.note(c);
  for (const c of changes) st.apply(c);
  return st;
}

/** 去掉最前面那個看不見的換行（M3）。 */
export const bodyOf = (s: string) => (s.startsWith("\n") ? s.slice(1) : s);

// ── 行與區塊（只給畫面、衝突單位、引用用） ──

/** 把字元序列切成行：每行＝開頭換行（第一行可能沒有）＋字。 */
export function linesOf(st: State, ids: readonly string[]): { text: string[]; ids: string[][] } {
  const rows: string[][] = [];
  for (const c of ids) {
    if (st.chars.get(c)!.ch === "\n" || rows.length === 0) rows.push([]);
    rows.at(-1)!.push(c);
  }
  return { ids: rows, text: rows.map((r) => bodyOf(st.str(r))) };
}

export function viewBlocks(st: State, ids: readonly string[]): { lines: ReturnType<typeof linesOf>; blocks: Block[] } {
  const lines = linesOf(st, ids);
  return { lines, blocks: blocksOf(lines.text) };
}

// ── 衝突（C） ──

export interface Pair { id: string; winner: Change; loser: Change; contested: (ch: string) => boolean }

function laterOf(st: State, x: Change, y: Change): [Change, Change] {
  if (st.variant === "laterByArrival") return st.order.indexOf(x) > st.order.indexOf(y) ? [x, y] : [y, x];
  return cmpKey(x, y) > 0 ? [x, y] : [y, x];
}

type Cache = Map<string, Map<string, number>>;

/** 某一版裡「字元 → 它所在的區塊」（空行不屬於任何區塊）。每一版只算一次。 */
function unitsAt(st: State, version: Set<string>, cache: Cache): Map<string, number> {
  const key = [...version].sort().join(",");
  let m = cache.get(key);
  if (m) return m;
  const base = replay(st.order.filter((c) => version.has(c.id)), st.variant);
  const { lines, blocks } = viewBlocks(base, base.mergedChars());
  m = new Map();
  blocks.forEach((b, u) => { if (b.kind !== "blank") for (let l = b.from; l <= b.to; l++) for (const c of lines.ids[l]!) m!.set(c, u); });
  cache.set(key, m);
  return m;
}

/** 還沒解決的衝突（C2）。version：只看某一版（某筆修改當時看得到的那些）。 */
export function openPairs(st: State, version?: ReadonlySet<string>, cache: Cache = new Map()): Pair[] {
  const edits = st.order.filter((c) => c.parents.length > 0 && (!version || version.has(c.id)));
  const out: Pair[] = [];
  const resolved = new Set<string>();
  for (const q of edits) for (const id of q.resolves) if (id.split("|").every((p) => st.anc.get(q.id)!.has(p))) resolved.add(id);
  for (let i = 0; i < edits.length; i++) for (let j = i + 1; j < edits.length; j++) {
    const x = edits[i]!, y = edits[j]!;
    const ax = st.anc.get(x.id)!, ay = st.anc.get(y.id)!;
    if (ax.has(y.id) || ay.has(x.id)) continue;
    const id = x.id < y.id ? `${x.id}|${y.id}` : `${y.id}|${x.id}`;
    if (resolved.has(id)) continue;
    const L = new Set([...ax].filter((c) => ay.has(c)));
    const unitOf = unitsAt(st, L, cache);
    // 打進去的字算碰到哪個區塊：寫完那一刻，它和哪些共同祖先版本的字在同一個區塊。自成一個新區塊的字不碰任何人。
    const insertedInto = (c: Change): number[] => {
      const ins = c.units.flatMap((u) => (u.k === "ins" ? [u.id] : []));
      if (ins.length === 0) return [];
      if (st.variant === "touchByPosition") return ins.map((id) => unit(st.chars.get(id)!.after));
      const after = unitsAt(st, new Set([...st.anc.get(c.id)!, c.id]), cache);
      const mine = new Set(ins.map((id) => after.get(id)).filter((u) => u !== undefined));
      return [...after].filter(([ch, u]) => mine.has(u) && unitOf.has(ch)).map(([ch]) => unitOf.get(ch)!);
    };
    const unit = (c: string | null): number => (c === null ? -1 : unitOf.get(c) ?? -1);
    // 被後來的貼上收回的剪下刪除不算碰到（解決衝突時取消的刪除照樣算，否則解決一對會讓另一對消失）。
    const undone = (ch: string, by: string) => (st.undels.get(ch) ?? []).some((u) => u.only === by);
    const removed = (c: Change) => c.units.flatMap((u) => (u.k === "del" && !undone(u.char, c.id) ? [u.char] : []));
    const touched = (c: Change): Set<number> => {
      const s = new Set<number>();
      if (c.move) return s;
      for (const u of insertedInto(c)) s.add(u);
      for (const ch of removed(c)) {
        // 刪換行＝併行：兩邊的區塊都算。
        for (const n of st.chars.get(ch)!.ch === "\n" ? [unit(ch), unit(st.chars.get(ch)!.after)] : [unit(ch)]) s.add(n);
      }
      // 取消刪除的字在共同版本裡是刪掉的，不在任何區塊：沿「打在誰後面」往回找到第一個還在的字。
      const anchored = (ch: string | null) => { while (ch !== null && !unitOf.has(ch)) ch = st.chars.get(ch)!.after; return unit(ch); };
      if (st.variant !== "undelNotTouch") for (const ch of c.undel) s.add(anchored(ch));
      s.delete(-1);
      return s;
    };
    const tx = touched(x), ty = touched(y);
    const shared = new Set([...tx].filter((u) => ty.has(u)));
    if (shared.size === 0) continue;
    const [winner, loser] = laterOf(st, x, y);
    const views = [x, y].map((c) => unitsAt(st, new Set([...st.anc.get(c.id)!, c.id]), cache));
    const common = [...unitOf].filter(([, u]) => shared.has(u)).map(([ch]) => ch);
    // 兩邊各自從同一組共同字往外長，再取聯集（依序長會讓結果看到達順序）。
    const inShared = new Set(common);
    for (const v of views) {
      const mine = new Set(common.map((ch) => v.get(ch)).filter((u) => u !== undefined));
      for (const [ch, u] of v) if (mine.has(u)) inShared.add(ch);
    }
    out.push({ id, winner, loser, contested: (ch) => inShared.has(ch) });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

type Aside = (id: string) => boolean;
const nothing: Aside = () => false;

/** C3：在字元 ch 上被擱置的修改。衝突的單位裡，顯示「相衝突的修改裡最晚那筆」看到的樣子（含它自己和看過它的修改）。 */
function asideResolver(st: State, pairs: readonly Pair[]): (ch: string) => Aside {
  const cache: Cache = new Map();
  const older = new Map<string, Pair[]>(); // 某筆修改當時就已經開著的衝突
  const pairsBefore = (w: string) => older.get(w) ?? older.set(w, openPairs(st, st.anc.get(w)!, cache)).get(w)!;
  const at = (open: readonly Pair[], ch: string): Aside => {
    const here = open.filter((p) => p.contested(ch));
    if (here.length === 0) return nothing;
    if (st.variant === "noKeepers") { const losers = new Set(here.map((p) => p.loser.id)); return (id) => losers.has(id); }
    const w = here.map((p) => p.winner).reduce((x, y) => laterOf(st, x, y)[0]);
    const saw = st.anc.get(w.id)!;
    const inner = at(pairsBefore(w.id), ch); // w 自己看到的也是一個衝突畫面
    return (id) => (saw.has(id) ? inner(id) : id !== w.id && !st.anc.get(id)!.has(w.id));
  };
  return (ch) => at(pairs, ch);
}

/** 畫面上的字元（含開頭換行）：合併結果套上衝突畫面。 */
export function shownChars(st: State, pairs: readonly Pair[] = openPairs(st)): string[] {
  const asideFor = asideResolver(st, pairs);
  return st.displayOrder().filter((ch) => {
    const aside = asideFor(ch);
    if (aside(st.chars.get(ch)!.by)) return false;
    if (!st.isDeleted(ch, aside)) return true;
    // 做壞版：輸方刪過的字一律救回來，不管勝方是不是也刪了它（conflict-model 的發現 1）。
    return st.variant === "reviveShared" && pairs.some((p) => p.contested(ch) && (st.dels.get(ch) ?? []).includes(p.loser.id));
  });
}

// ── 衝突說明（C7） ──

export interface Note { pair: string; chars: string[]; text: string }

/** C7：每個開著的衝突，對「被擱置的每一支的最後一筆」（含清單上的輸方），顯示它當時看到的整個衝突區塊。
 *  只存清單上那一筆打的字不夠：藏起來的字可能是它之前的修改寫的。 */
export function conflictNotes(st: State, pairs: readonly Pair[] = openPairs(st)): Note[] {
  if (st.variant === "noteLoserOnly") {
    // 做壞版（上一版的說明）：只列清單上輸方那一筆打的字。
    return pairs.map((p) => { const chars = p.loser.units.flatMap((u) => (u.k === "ins" ? [u.id] : [])); return { pair: p.id, chars, text: st.str(chars) }; });
  }
  const asideFor = asideResolver(st, pairs);
  const aside = new Set<string>();
  for (const ch of st.displayOrder()) {
    const a = asideFor(ch);
    for (const c of st.order) if (c.parents.length > 0 && a(c.id)) aside.add(c.id);
  }
  const heads = [...aside].filter((h) => ![...aside].some((d) => st.anc.get(d)!.has(h)));
  const noteOf = (p: Pair, h: string): Note => {
    const version = st.anc.get(h)!;
    const seen = replay(st.order.filter((c) => c.id === h || version.has(c.id)), st.variant);
    const { lines, blocks } = viewBlocks(seen, shownChars(seen));
    const chars = blocks.flatMap((b) => {
      const ids = lines.ids.slice(b.from, b.to + 1).flat();
      return b.kind !== "blank" && ids.some((c) => p.contested(c)) ? ids : [];
    });
    return { pair: p.id, chars, text: bodyOf(seen.str(chars)) };
  };
  const notes = pairs.flatMap((p) => [...new Set([p.loser.id, ...heads])].map((h) => noteOf(p, h)));
  // 藏起來、但沒有哪一支最後還看得到的字（那一支後來自己也看不到它）：再列寫它那一筆當時看到的區塊。
  if (st.variant === "noteHeadsOnly") return notes;
  const covered = new Set(notes.flatMap((n) => n.chars));
  for (const ch of st.mergedChars()) {
    if (covered.has(ch) || st.chars.get(ch)!.ch === "\n" || !asideFor(ch)(st.chars.get(ch)!.by)) continue;
    for (const p of pairs.filter((q) => q.contested(ch))) {
      const n = noteOf(p, st.chars.get(ch)!.by);
      for (const c of n.chars) covered.add(c);
      notes.push(n);
    }
  }
  return notes;
}

// ── 搬移被蓋過的通知（P10） ──

/** move 搬的字（chars）最後顯示在另一次**同時**的搬移 by 那裡：由修改集合現算，每台算出一樣的通知。 */
export function overriddenMoves(st: State): Array<{ move: string; by: string; chars: string[] }> {
  const out = new Map<string, { move: string; by: string; chars: string[] }>();
  for (const m of st.changes.values()) {
    for (const ch of m.move?.chars ?? []) {
      const by = st.winner.get(ch)!.rank;
      if (!by?.move || by.id === m.id || st.anc.get(by.id)!.has(m.id) || st.anc.get(m.id)!.has(by.id)) continue;
      const key = `${m.id}|${by.id}`;
      (out.get(key) ?? out.set(key, { move: m.id, by: by.id, chars: [] }).get(key)!).chars.push(ch);
    }
  }
  return [...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v);
}

// ── 引用（F） ──

export interface Ref { chars: string[]; line: number }
export type Target = { state: "sure" | "maybe"; block: number; chars: string[] } | { state: "lost" };

export function makeRef(st: State, shown: readonly string[], block: number): Ref {
  const { lines, blocks } = viewBlocks(st, shown);
  const b = blocks[block]!;
  const ids = lines.ids.slice(b.from, b.to + 1).flat();
  return { chars: ids.filter((c) => st.chars.get(c)!.ch !== "\n"), line: b.from };
}

export function resolveRef(st: State, shown: readonly string[], ref: Ref): Target {
  const { lines, blocks } = viewBlocks(st, shown);
  const inBlock = blocks.map((b) => lines.ids.slice(b.from, b.to + 1).flat());
  const where = new Map<string, number>();
  inBlock.forEach((ids, i) => { if (blocks[i]!.kind !== "blank") for (const c of ids) where.set(c, i); });
  const at = (i: number, state: "sure" | "maybe"): Target => ({ state, block: i, chars: inBlock[i]! });
  if (st.variant === "refByPosition" || st.variant === "refByOpener") {
    const i = st.variant === "refByPosition"
      ? blocks.findIndex((b) => b.from <= ref.line && ref.line <= b.to)
      : inBlock.findIndex((ids) => ids.includes(openerOf(st, ref.chars[0]!)));
    return i < 0 ? { state: "lost" } : at(i, "sure");
  }
  const alive = ref.chars.filter((c) => where.has(c));
  if (alive.length === 0) return { state: "lost" };
  // 標籤位置照現有的 splitAnchorSpan／區塊規則：段落看最後一行，其他看第一行。
  const tagLine = (b: Block) => lines.text[b.kind === "para" ? b.to : b.from]!;
  const tagged = [...new Set(alive.map((c) => where.get(c)!))].find((i) => /\{[^{}]+\}\s*$/.test(tagLine(blocks[i]!)));
  return at(tagged ?? where.get(alive[0]!)!, alive.length * 2 >= ref.chars.length ? "sure" : "maybe");
}

function openerOf(st: State, c: string): string {
  while (st.chars.get(c)!.ch !== "\n") c = st.chars.get(c)!.after!;
  return c;
}
