// The one copy of how the fake servers of the tests take a delivery of recorded typing, by the rules of spine/typingMarks.ts
// `judgeTyping`. What a server does with the text it takes (its merge, its rooms) is each fake's own.
import { Replica, type LiveEdit } from "@onden/markdown/replay";

export type TypingMarks = Map<string, { n: number; followed?: boolean }>;
export type TypingRefusal = { kind: "typing_unusable" } | { kind: "typing_out_of_order"; waiting: string[] };

export const writerOf = (e: LiveEdit) => e.id.slice(0, e.id.lastIndexOf(":"));
export const lastOf = (edits: LiveEdit[], writer: string) => edits.filter((e) => writerOf(e) === writer).reduce((n, e) => Math.max(n, Number(e.id.slice(writer.length + 1))), 0);

/** Refuses the delivery, or says what to merge (`base` -> `incoming`) and, once that is saved, `commit` marks it taken.
 *  `holds`: whether the server still has the text the record was made on. */
export function judgeDelivery(
  marks: TypingMarks,
  markdown: string,
  { writer, record, after, carry, room }: { writer: string; record: Parameters<typeof Replica.render>[0]; after: string[]; carry?: boolean; room?: unknown },
  holds: (base: string) => boolean,
): TypingRefusal | { base: string; incoming: string; last: number; commit(): void } {
  const last = lastOf(record.edits, writer);
  for (const w of [writer, ...after]) {
    if ((marks.get(w)?.n ?? 0) > lastOf(record.edits, w) && !(w === writer && carry && room && !lastOf(record.edits, w))) return { kind: "typing_unusable" };
  }
  const own = marks.get(writer);
  if (own?.followed && last > own.n) return { kind: "typing_unusable" };
  const waiting = after.filter((w) => (marks.get(w)?.n ?? -1) < lastOf(record.edits, w));
  if (waiting.length) return { kind: "typing_out_of_order", waiting };
  if (!holds(record.base)) return { kind: "typing_unusable" };
  // (an outside save's edit, which a room named for its text: taken)
  const covered = (e: LiveEdit) => writerOf(e).startsWith("stored-") || Number(e.id.slice(e.id.lastIndexOf(":") + 1)) <= (marks.get(writerOf(e))?.n ?? 0);
  const read = Replica.render(record, covered, carry ? () => true : (e) => writerOf(e) === writer);
  if (!read.ok || read.screen !== markdown || read.touchesUncovered) return { kind: "typing_unusable" };
  return {
    base: read.base, incoming: read.incoming, last,
    commit() {
      // (a mark never goes back: a delivery may hold none of the writer's own edits, its earlier ones being in `base`)
      marks.set(writer, { ...own, n: Math.max(last, own?.n ?? 0) });
      for (const w of after) marks.set(w, { n: marks.get(w)!.n, followed: true });
      for (const w of carry ? new Set(record.edits.map(writerOf)) : []) {
        if (w !== writer && !after.includes(w) && lastOf(record.edits, w) > (marks.get(w)?.n ?? 0)) marks.set(w, { ...marks.get(w), n: lastOf(record.edits, w) });
      }
    },
  };
}

type Typing = Parameters<typeof judgeDelivery>[2] & { room?: { epoch: string; version: number } };
export type TypingAnswer = { markdown: string; typing_taken?: { writer: string; n: number }; error?: string; waiting?: string[] };

/** One backend's side of recorded typing: the texts its note has had, and how far it took each writer. */
export class TypingDesk {
  private marks: TypingMarks = new Map();
  private had: Set<string>;
  constructor(start: string) { this.had = new Set([start]); }
  hold(...texts: string[]): void { for (const text of texts) this.had.add(text); }
  /** What a save marked: the room's own store, or an ordinary save of what it holds. */
  mark(writes: readonly { writer: string; n: number }[]): void {
    for (const { writer, n } of writes) this.marks.set(writer, { ...this.marks.get(writer), n: Math.max(n, this.marks.get(writer)?.n ?? 0) });
  }
  /** services/typingDelivery.ts `takenByRoom`: the room the record came out of is handed its own edits. */
  async takenByRoom(
    room: { madeAs: string; deliver(writer: string, version: number, edits: readonly LiveEdit[]): Promise<string> },
    markdown: string,
    { writer, record, after, room: from }: Typing,
  ): Promise<{ writer: string; n: number } | null> {
    if (from?.epoch !== room.madeAs || after.length) return null;
    const drawn = Replica.render(record, () => true, () => false);
    const own = record.edits.filter((e) => writerOf(e) === writer);
    if (!drawn.ok || drawn.screen !== markdown || !own.length || await room.deliver(writer, from.version, own) !== "stored") return null;
    const n = lastOf(record.edits, writer);
    return (this.marks.get(writer)?.n ?? 0) >= n ? { writer, n } : null;
  }
  /** `write` merges and saves as an ordinary save does; `now` is the note's text. */
  async take(markdown: string, typing: Typing, now: () => string, write: (text: string, base: string) => unknown): Promise<TypingAnswer> {
    const read = judgeDelivery(this.marks, markdown, typing, (base) => this.had.has(base));
    if ("kind" in read) return { markdown: now(), error: read.kind, ..."waiting" in read ? { waiting: read.waiting } : {} };
    await write(read.incoming, read.base);
    read.commit();
    return { markdown: now(), typing_taken: { writer: typing.writer, n: read.last } };
  }
}
