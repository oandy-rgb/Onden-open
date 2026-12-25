// Where a received attribute's value came from. `node_attributes.source` is no unit, so a merge that wrote a value left the column saying what this node's earlier
// value came from: a value set by hand elsewhere was replaced by the next save of the note's text here. The column follows the winning write's mark (`meta.source`,
// the stamp trigger) instead. Pure; `storeMergedRows` (./dbRows.ts) stores the answer
// where the stamp triggers stand aside, so writing the column stamps nothing.
//
// receivedSource(write)  the source to store, or null: leave the column.
//   1. a hand write (ui, or the older `explicit`) among the writes that hold the winning value: ui, so two devices that wrote one value do not lose that a person set it.
//      Not one the winner's own node made before the winner (a removed row made again keeps that stamp): that node's column says the winner's source;
//   2. else the winning write's mark;
//   3. a winning write with no mark (an earlier version made it), new here, whose value the sender's row shows:
//      - the sender wrote it: the sender's column — that node set its own column when it wrote;
//      - the sender only passed it on, and may hold a column that never followed: `ui` when that column says a person set it AND the value shown here changes by it,
//        else this node's column stays. A person's value is kept rather than one more value left to the text.
//      A mark this version does not know counts as no mark, and is never stored.
//
// writeSource(cell, star, key)  which source wrote this cell, or null: the one reading of a mark, also behind the writes a note's text decides and a
//   person's choice between versions (dbUnits.ts writeSources, read by ../noteConflicts.ts).
import { PERSON_SOURCE, STAMPED_ATTRIBUTE_SOURCES } from "../attributeSource.js";
import { type Cell, type Unit, stampKey } from "./unit.js";

/** The source a write says, when it is one a row under `key` may hold (`import` names only the importer's own keys, dbUnits.ts checkAttribute). */
function markOf(c: Cell, key: string): string | null {
  const said = (c.meta as { source?: string } | undefined)?.source;
  if (!said || !STAMPED_ATTRIBUTE_SOURCES.includes(said)) return null;
  return said === "import" && !key.startsWith("_import_") ? null : said;
}

/** A cell of the value unit that is a creation's value carries no mark of its own: the creation's `*` (`star`) says it. */
export function writeSource(cell: Cell, star: Unit, key: string): string | null {
  return markOf(cell, key) ?? star.filter((h) => stampKey(h.stamp) === stampKey(cell.stamp)).map((h) => markOf(h, key)).find((s) => s !== null) ?? null;
}

type ReceivedWrite = {
  key: string;
  /** The node the bundle came from (none: no bundle brought it). */
  sender: string | undefined;
  /** The merged `value` unit (none: the value follows the creation) and the merged `*`. */
  value: Unit | undefined; star: Unit;
  /** The value this node showed before the merge (undefined: it had no such row). */
  shownBefore: string | null | undefined;
  /** The stamps this node held of the two before the merge. */
  heldHere: readonly Cell[];
  /** What the bundle's copy of the row says, and the stamps it carried of the two. */
  sent: { value: unknown; source: unknown } | undefined; sentCells: readonly Cell[];
};

export function receivedSource({ key, sender, value, star, shownBefore, heldHere, sent, sentCells }: ReceivedWrite): string | null {
  const marked = (c: Cell) => writeSource(c, star, key);
  const byPerson = (source: unknown) => source === PERSON_SOURCE || source === "explicit";
  const cells: Unit = value ?? [star[0]!];
  const win = cells[0]!;
  const same = value ? cells.filter((c) => !c.deleted && c.value === win.value) : cells;
  const earlierOfWinner = (c: Cell) => c.stamp.origin === win.stamp.origin && c.stamp.seq < win.stamp.seq;
  if (same.some((c) => !earlierOfWinner(c) && byPerson(marked(c)))) return PERSON_SOURCE;
  const mark = marked(win);
  if (mark) return mark;
  const is = (c: Cell) => stampKey(c.stamp) === stampKey(win.stamp);
  if (heldHere.some(is) || !sent || !sentCells.some(is)) return null;
  if (value && String(sent.value) !== win.value) return null;
  const column = sent.source as string;
  if (win.stamp.origin !== sender) return byPerson(column) && value && shownBefore !== undefined && shownBefore !== win.value ? PERSON_SOURCE : null;
  return STAMPED_ATTRIBUTE_SOURCES.includes(column) ? column : null;
}
