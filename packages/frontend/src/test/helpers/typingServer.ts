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
  { writer, record, after }: { writer: string; record: Parameters<typeof Replica.render>[0]; after: string[] },
  holds: (base: string) => boolean,
): TypingRefusal | { base: string; incoming: string; last: number; commit(): void } {
  const last = lastOf(record.edits, writer);
  for (const w of new Set([writer, ...after, ...record.edits.map(writerOf)])) {
    if ((marks.get(w)?.n ?? 0) > lastOf(record.edits, w)) return { kind: "typing_unusable" };
  }
  const own = marks.get(writer);
  if (own?.followed && last > own.n) return { kind: "typing_unusable" };
  const waiting = after.filter((w) => (marks.get(w)?.n ?? -1) < lastOf(record.edits, w));
  if (waiting.length) return { kind: "typing_out_of_order", waiting };
  if (!holds(record.base)) return { kind: "typing_unusable" };
  const covered = (e: LiveEdit) => Number(e.id.slice(e.id.lastIndexOf(":") + 1)) <= (marks.get(writerOf(e))?.n ?? 0);
  const read = Replica.render(record, covered, (e) => writerOf(e) === writer);
  if (!read.ok || read.screen !== markdown || read.touchesUncovered) return { kind: "typing_unusable" };
  return {
    base: read.base, incoming: read.incoming, last,
    commit() {
      marks.set(writer, { ...own, n: last });
      for (const w of after) marks.set(w, { n: marks.get(w)!.n, followed: true });
    },
  };
}
