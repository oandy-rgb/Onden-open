// 一台裝置的畫面動作（P5、P6、C4）。這裡是「政策」：決定一個動作要寫哪些字元和位置；合併在 model.ts。
import { conflictNotes, openPairs, replay, shownChars, bodyOf, viewBlocks, type Change, type State, type Variant, type Pair } from "./model.js";

export class Replica {
  log: Change[] = [];
  nextSeq = 0;
  clock = 0;
  constructor(readonly agent: string, readonly variant: Variant = "ok") {}

  has(id: string) { return this.log.some((c) => c.id === id); }
  receive(c: Change) { if (!this.has(c.id)) this.log.push(c); }
  state(): State { return replay(this.log, this.variant); }
  notes(): string[] { return conflictNotes(this.state()).map((n) => n.text); }
  /** 使用者看到的正文。 */
  body(): string { const st = this.state(); return bodyOf(st.str(shownChars(st))); }

  private open(): Draft {
    const st = this.state();
    const parents = st.order.filter((c) => !st.order.some((d) => d.parents.includes(c.id))).map((c) => c.id).sort();
    const at = Math.max(this.clock, ...parents.map((p) => st.changes.get(p)!.at + 1));
    const c: Change = { id: `${this.agent}:${this.nextSeq}`, agent: this.agent, seq: this.nextSeq, at, parents, units: [], undel: [], resolves: [], patch: [] };
    const pairs = openPairs(st);
    st.begin(c);
    return new Draft(this, st, c, pairs);
  }

  /** P3b：寫完這一筆時，哪些換行算「起一個獨立新段」：出現了「前面隔一個空行、字全是這次打的」新區塊，
   *  就記它的開頭換行和前面那些空行（空行可能是前幾次存檔打的）。detachEager／detachStrict 是試過、不成立的記法。 */
  private detachedOf(d: Draft): string[] {
    const mine = new Set(d.c.units.flatMap((u) => (u.k === "ins" ? [u.id] : [])));
    const { lines, blocks } = viewBlocks(d.st, d.shown());
    const blank = (i: number) => lines.text[i]!.trim() === "";
    // 換行可能是前幾次存檔打的：只看區塊的「字」是不是這次打的。
    const late = this.variant !== "detachEager" && this.variant !== "detachStrict";
    const fresh = blocks.filter((b) => {
      const ids = lines.ids.slice(b.from, b.to + 1).flat().filter((c) => !late || d.st.chars.get(c)!.ch !== "\n");
      return b.kind !== "blank" && b.from > 0 && blank(b.from - 1) && ids.length > 0 && ids.every((c) => mine.has(c));
    });
    const at = new Set<number>();
    for (const b of fresh) { at.add(b.from); for (let i = b.from - 1; i >= 0 && blank(i); i--) at.add(i); }
    if (this.variant === "detachEager") lines.text.forEach((_, i) => { if (blank(i)) at.add(i); });
    return [...at].map((i) => lines.ids[i]![0]!).filter((c) => (late || mine.has(c)) && d.st.chars.get(c)!.ch === "\n");
  }

  private commit(d: Draft): Change {
    if (!d.c.move && d.c.parents.length > 0) {
      const marks = this.detachedOf(d);
      if (marks.length > 0) d.c.detached = marks;
    }
    this.nextSeq = Math.max(d.seq, this.nextSeq + 1);
    this.log.push(d.c);
    return d.c;
  }

  /** 第一筆：整份底稿（含開頭那個看不見的換行）。 */
  base(text: string): Change {
    const d = this.open();
    d.insertAfter(null, "\n" + text);
    return this.commit(d);
  }

  /** 在畫面正文的 pos 刪 del 個字、插 ins。 */
  splice(pos: number, del: number, ins: string): Change {
    const d = this.open();
    // M3：畫面第一行沒有開頭換行（併段碰上搬移或剪下）時先補回那個看不見的換行，否則這次打字會吃掉下一個空行。
    const first = d.shown()[0];
    if (first !== undefined && d.st.chars.get(first)!.ch !== "\n") d.insertAfter(null, "\n");
    const before = d.shown();
    const lead = d.st.str(before).length - bodyOf(d.st.str(before)).length;
    const from = pos + lead;
    const hit = d.materialize([...before.slice(Math.max(0, from - 1), from + del)]);
    if (this.variant === "autoResolve") d.c.resolves = hit.map((p) => p.id); // 做壞版：打一個字衝突就自己關掉
    let left = from === 0 ? null : before[from - 1]!;
    for (const ch of before.slice(from, from + del)) d.remove(ch);
    if (ins) d.insertAfter(left, ins);
    return this.commit(d);
  }

  /** 使用者按「解決」：保留目前看到的內容，關掉碰到第 k 個區塊的衝突。 */
  resolve(k: number): Change {
    const d = this.open();
    const { lines, from, to } = this.blockLines(d, k);
    const hit = d.materialize(lines.ids.slice(from, to + 1).flat());
    d.c.resolves = hit.map((p) => p.id);
    return this.commit(d);
  }

  /** 第 k 個區塊（不算空行）的行範圍。 */
  private blockLines(d: Draft, k: number) {
    const shown = d.shown();
    const { lines, blocks } = viewBlocks(d.st, shown);
    const b = blocks.filter((x) => x.kind !== "blank")[k]!;
    return { shown, lines, from: b.from, to: b.to };
  }

  /** 標題的整個小節：到下一個同級或更高級標題之前的最後一個區塊（和產品「標題的範圍」同一個意思）。 */
  private sectionLines(d: Draft, k: number) {
    const at = this.blockLines(d, k);
    const { blocks } = viewBlocks(d.st, at.shown);
    const solid = blocks.filter((x) => x.kind !== "blank");
    const level = (i: number) => /^#*/.exec(at.lines.text[solid[i]!.from]!)![0].length;
    let last = k;
    while (last + 1 < solid.length && !(solid[last + 1]!.kind === "heading" && level(last + 1) <= level(k))) last++;
    return { ...at, to: solid[last]!.to };
  }

  /** P4：拿起一個區塊＝它前面那個空行（沒有就先打一個）加上它自己，到下一個看得到的換行之前的所有字元（含刪掉的）。
   *  空行跟著區塊走，兩台搬到同一個地方時各自帶著空行，不會黏在一起。 */
  private range(d: Draft, k: number, section = false): { chars: string[]; ends: string[] } {
    const span = () => (section ? this.sectionLines(d, k) : this.blockLines(d, k));
    let { lines, from, to } = span();
    const sep = this.variant !== "noSeparator";
    const blankBefore = () => from > 0 && lines.text[from - 1]!.trim() === "";
    if (sep && !blankBefore()) {
      const left = from === 0 ? null : lines.ids[from - 1]!.at(-1)!;
      if (left !== null) d.materialize([left]);
      d.insertAfter(left, "\n");
      ({ lines, from, to } = span());
    }
    const all = d.st.displayOrder();
    const start = all.indexOf(lines.ids[sep && blankBefore() ? from - 1 : from]![0]!);
    const next = lines.ids[to + 1]?.[0];
    const stop = next === undefined ? all.length : all.indexOf(next);
    const ends: string[] = [];
    for (let i = to + 1; i < lines.ids.length; i++) {
      ends.push(lines.ids[i]![0]!);
      if (lines.text[i]!.trim() !== "") break;
    }
    return { chars: all.slice(start, stop), ends };
  }

  /** 目的地：第 j 個區塊之前（j＝區塊數＝最後面）＝緊接在前一個區塊的最後一行後面。第 j 塊自己沒有空行時補一個。 */
  private destination(d: Draft, j: number, picked: readonly string[]): { left: string | null; right: string | null; behind?: string } | null {
    const shown = d.shown().filter((c) => !picked.includes(c));
    const { lines, blocks } = viewBlocks(d.st, shown);
    const solid = blocks.filter((x) => x.kind !== "blank");
    const prev = solid[Math.min(j, solid.length) - 1];
    const left = prev ? lines.ids[prev.to]!.at(-1)! : null;
    if (left !== null) d.materialize([left]);
    const slot = left === null ? null : d.st.winner.get(left)!.key;
    let right = d.rightOf(slot);
    const nextBlock = solid[j];
    const spaced = nextBlock !== undefined && nextBlock.from > 0 && lines.text[nextBlock.from - 1]!.trim() === "";
    if (this.variant !== "noSeparator" && nextBlock !== undefined && !spaced) { d.insertAfter(left, "\n"); right = d.rightOf(slot); }
    const anchored = this.anchorBefore(d, slot, right);
    return { left: anchored, right, ...(anchored === slot ? {} : { behind: slot! }) };
  }

  /** P2b：目的地記成「放在 right 前面」（left 用 right 那個位置的左原點），不記「接在 slot 後面」。
   *  記成後者，搬來的區塊和別台同時接在 slot 後面打的字搶同一個點，會插在兩個字中間；
   *  記成前者，它排在那些字全部後面。合併規則不變，只是寫的那台記的值不同。
   *  兩種情形退回記 slot：slot 是搬來或跟著走的位置；right 前面已經掛著同樣記法的另一次搬移（彼此照來源排，會排錯）。 */
  private anchorBefore(d: Draft, slot: string | null, right: string | null): string | null {
    if (this.variant === "destAfterLeft" || slot === null || right === null || slot.includes("@")) return slot;
    const x = d.st.slots.find((s) => s.key === right)!;
    const rival = d.st.slots.some((o) => o.cls === 1 && o.left === x.left && o.right === right);
    return rival ? slot : x.left;
  }

  /** 拖拉／上移下移：把第 k 個區塊放到（拿掉它之後的）第 j 個區塊之前。 */
  /** section：拖標題＝整個小節一起搬（畫面政策，合併規則不知道有標題）。 */
  move(k: number, j: number, section = false): Change {
    const d = this.open();
    const { chars, ends } = this.range(d, k, section);
    const dest = this.destination(d, j, chars)!;
    if (this.variant === "moveAsCopy") {
      // 做壞版＝今天的行為：刪掉再打一份新的。
      const live = chars.filter((c) => !d.st.isDeleted(c));
      const text = d.st.str(live);
      for (const ch of live) d.remove(ch);
      d.insertAt(dest.left, dest.right, text);
      return this.commit(d);
    }
    d.moveChars(chars, { ...dest, ends, section }, d.c.id);
    return this.commit(d);
  }

  /** 搬任意一段字（不只整個區塊）：畫面正文的 [from, to) 放到第 gap 個字前面（gap 不在段中）。不補空行。 */
  moveText(from: number, to: number, gap: number): Change {
    const d = this.open();
    const shown = d.shown(); // shown[0] 是開頭那個看不見的換行
    const slot = d.st.winner.get(shown[gap]!)!.key;
    d.moveChars(shown.slice(from + 1, to + 1), { left: slot, right: d.rightOf(slot), ends: [] }, d.c.id);
    return this.commit(d);
  }

  cut(k: number): Change {
    const d = this.open();
    // C4：剪下衝突中的區塊也是「在裡面改」：先把畫面變成真的，再剪。
    const at = this.blockLines(d, k);
    d.materialize(at.lines.ids.slice(at.from, at.to + 1).flat());
    const { chars, ends } = this.range(d, k);
    d.c.cut = chars;
    d.c.cutEnds = ends;
    const mine: string[] = [];
    for (const ch of chars) if (!d.st.isDeleted(ch)) { d.remove(ch); mine.push(ch); }
    d.c.cutDeleted = mine;
    return this.commit(d);
  }

  /** P6：貼回剪下的整個區塊＝搬移＋取消那次刪除。 */
  paste(cut: Change, j: number): Change {
    const d = this.open();
    const chars = cut.cut!;
    const dest = this.destination(d, j, chars)!;
    const mine = cut.cutDeleted!;
    if (this.variant === "moveAsCopy") { d.insertAt(dest.left, dest.right, d.st.str(mine)); return this.commit(d); }
    d.moveChars(chars, { ...dest, ends: cut.cutEnds! }, cut.id);
    d.c.undel = mine;
    d.c.undelOnly = cut.id;
    d.st.undo(d.c, mine);
    return this.commit(d);
  }
}

export class NotStorable extends Error {}

/** 正在打的一筆修改：每個單位立刻套到自己這份狀態上。 */
class Draft {
  seq: number;
  constructor(readonly r: Replica, readonly st: State, readonly c: Change, private pairs: Pair[]) { this.seq = c.seq; }

  shown(): string[] { return shownChars(this.st, this.pairs); }
  rightOf(left: string | null): string | null {
    const i = left === null ? -1 : this.st.slots.findIndex((s) => s.key === left);
    return this.st.slots[i + 1]?.key ?? null;
  }
  private push(u: Change["units"][number]) { this.c.units.push(u); this.st.unit(this.c, u); }

  insertAt(left: string | null, right: string | null, text: string): string {
    // P10：[位置, 刪, 插] 只能說「插在某個看得到的字後面」。
    const after = left === null ? null : this.st.slots.find((s) => s.key === left)!.char;
    if (after !== null && this.st.isDeleted(after)) throw new NotStorable(`插在已刪掉的字後面（${after}）`);
    let last = "";
    for (const ch of text) {
      const id = `${this.r.agent}:${this.seq++}`;
      this.push({ k: "ins", id, ch, left, right });
      this.c.patch.push([this.st.mergedChars().indexOf(id), 0, ch]);
      left = last = id;
    }
    return last;
  }

  /** 插在字元 left 後面（它顯示的那個位置）。 */
  insertAfter(left: string | null, text: string): string {
    const slot = left === null ? null : this.st.winner.get(left)!.key;
    return this.insertAt(slot, this.rightOf(slot), text);
  }

  remove(char: string): void {
    if (this.st.isDeleted(char)) throw new NotStorable(`刪一個合併文字裡沒有的字（${char}）`);
    const i = this.st.mergedChars().indexOf(char);
    this.seq++;
    this.push({ k: "del", char });
    if (i >= 0) this.c.patch.push([i, 1, ""]);
  }

  moveChars(chars: string[], dest: { left: string | null; right: string | null; behind?: string; ends: string[]; section?: boolean }, pickup: string): void {
    this.c.move = { chars, ...dest, pickup };
    this.seq = Math.max(this.seq, this.c.seq + chars.length);
    this.st.move(this.c);
  }

  /** C4：改到的地方在衝突單位裡 → 先把畫面變成真的（修改紀錄的位置只能指真的文字）。衝突照樣開著。回傳牽涉到的衝突。 */
  materialize(near: string[]): Pair[] {
    if (this.r.variant === "noMaterialize") return [];
    let hit = this.pairs.filter((p) => near.some((c) => p.contested(c)));
    if (hit.length === 0) return [];
    // 和這幾對共用字元的一起處理。
    const all = this.st.displayOrder();
    for (let grew = true; grew; ) {
      const more = this.pairs.filter((p) => !hit.includes(p) && all.some((c) => p.contested(c) && hit.some((h) => h.contested(c))));
      grew = more.length > 0;
      hit = hit.concat(more);
    }
    const shown = new Set(this.shown());
    const undel: string[] = [];
    for (const ch of all) {
      if (!hit.some((p) => p.contested(ch))) continue;
      const merged = !this.st.isDeleted(ch);
      if (merged && !shown.has(ch)) this.remove(ch);
      else if (!merged && shown.has(ch)) undel.push(ch);
    }
    this.c.undel.push(...undel);
    this.st.undo(this.c, undel);
    return hit;
  }
}
