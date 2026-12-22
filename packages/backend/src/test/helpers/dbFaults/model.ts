// What the database-fault test expects each note to be (dbFaults.integration.test.ts): the state its last ACKNOWLEDGED write left, or, while a write's answer
// was lost to a fault, the two states it may be in (before and after that write). The test reads the note back once the centre is up again: it must be one
// of them, and from then on that is what it is. A note is written on one node only (its home: the centre or one device); the other nodes see it only
// through exchanges, so after the exchanges go quiet every node must show every note as its home shows it.
export type Shape = { status: "live" | "trashed" | "gone"; title: string; markdown: string };

export type Note = {
  /** Unknown until the answer of a create without a client-chosen id is read (the note is then found by its title, which is unique in a run). */
  id: string | null;
  home: string;
  title: string;
  /** One shape when known; two while a write's answer was lost. */
  possible: Shape[];
};

/** A write sent with an Idempotency-Key, kept to be sent again (the retry op). `applied` is known once its answer arrived or the note was read back. */
export type Sent = {
  key: string;
  method: "POST" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  note: Note;
  /** The shape this write leaves when it is applied to `from`. */
  effect: (from: Shape) => Shape;
  applied: boolean | "unknown";
  /** The shape before the write, to tell after a read-back whether it was applied. */
  before: Shape | null;
};

export const sameShape = (a: Shape, b: Shape) => a.status === b.status && (a.status === "gone" || (a.title === b.title && a.markdown.trimEnd() === b.markdown.trimEnd()));
export const describeShape = (s: Shape) => (s.status === "gone" ? "gone" : `${s.status} "${s.title}" (${s.markdown.length} chars, ends "${s.markdown.trimEnd().slice(-24)}")`);

/** The one shape of a note whose fate is known. */
export function known(note: Note): Shape {
  if (note.possible.length !== 1) throw new Error(`note "${note.title}" is not settled (${note.possible.length} possible states)`);
  return note.possible[0]!;
}
