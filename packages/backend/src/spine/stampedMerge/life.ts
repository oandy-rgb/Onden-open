// The generations of a row: how store.ts tells, from the SET of writes alone, whether a row exists, which generation a write belongs to, and which writes a
// permanent delete or a person's "set aside" ended (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.2, §2.5, §2.6, §2.11). Pure.
//
//   life        per row, a number that only grows: 0 never made, odd alive, even permanently deleted. It is the LARGEST life of the row's life events (its `*`
//               cells: a creation of generation g is 2g − 1, a permanent delete of generation g is 2g). Taking the largest is why it does not depend on the order
//               in which the events arrive, nor on how many times.
//   generation  ceil(life / 2). Every write carries the generation its row was in when it was written (unit.ts `gen`); a write of an earlier generation is never
//               shown in a later one, and a `saw` only speaks of writes of its own generation (unit.ts `covers`).
//   DeleteHeld  what a permanent delete's node held of the generation it ended: per field, the `saw` a write made on top of that field's heads would carry. The
//               model's set of dots (§2.11 `seen`) restricted to one field and one generation is closed downwards per origin: a node that wrote a field twice in
//               one generation had seen its first write when it made the second (only a dead generation ends a write, and nobody writes a dead generation). So
//               one number per origin PER FIELD says exactly that set, and across the fields of a row it has the gaps §2.6 asks for. One number per origin for
//               the whole row (issue #2212) says more than was held: a deleter that holds a node's later title edit but not its earlier slug edit would end it.
//   dismissed   what a person set aside in the list of writes a permanent delete had not seen (§2.5 option 1: "存成新筆記" or "不要了"): per generation and field,
//               in the same form, the chosen cells WITH what they had seen of that field, so a write one of them had replaced keeps its witness (§2.11
//               property 1). Per field, not per dot: setting aside the title of a rename keeps its slug in the list (§6.6, second case). A set-aside also
//               carries `after`, the life events that had ended those generations on its node (`lifeEventsAfter`): read by nothing here, kept for §2.12.
// A write is ENDED when its generation is dead and the generation's deletes held it, or a person set it aside. store.ts drops ended writes and the writes another
// write of their own field and generation had seen; that is all a merge ever drops, and it never makes a write of its own.

import { type Cell, type Json, type Saw, type Unit, cellGeneration, sawHolds, sawOf, stampKey } from "./unit.js";

/** The life a life event (a `*` cell) gives its row. */
const lifeOfEvent = (c: Cell): number => 2 * cellGeneration(c) - (c.deleted ? 0 : 1);
/** A row's life: the largest of its life events' (0: never made). */
export const lifeOfRow = (star: Unit | undefined): number => (star ?? []).reduce((m, c) => Math.max(m, lifeOfEvent(c)), 0);
export const generationOf = (life: number): number => Math.ceil(life / 2);
export const isAlive = (life: number): boolean => life % 2 === 1;
/** Whether a write of generation `cellGen` shows in generation `gen` of its row (as a head of a field, when the row is alive in `gen`). */
export const shownIn = (c: Pick<Cell, "gen">, gen: number): boolean => cellGeneration(c) === gen;

/** Per origin, the larger number. */
const joinSaw = (a: Saw | undefined, b: Saw): Saw => {
  const out: Record<string, number> = { ...a };
  for (const [o, n] of Object.entries(b)) out[o] = Math.max(out[o] ?? -1, n);
  return Object.fromEntries(Object.entries(out).sort(([x], [y]) => (x < y ? -1 : 1)));
};

/** field → what was held of it (see the file header). */
export type DeleteHeld = Readonly<Record<string, Saw>>;
/** What a node that holds these heads (per field, of one generation) holds: the `meta.seen` of its permanent delete. Empty fields are left out. */
export function heldOfHeads(fields: Iterable<readonly [string, Unit]>): DeleteHeld {
  const out: Record<string, Saw> = {};
  for (const [field, heads] of [...fields].sort(([a], [b]) => (a < b ? -1 : 1))) if (heads.length) out[field] = sawOf(heads);
  return out;
}
/** Two deletes of one generation (two nodes deleted it without seeing each other): what either held. */
export function joinHeld(a: DeleteHeld | undefined, b: DeleteHeld): DeleteHeld {
  const out: Record<string, Saw> = { ...a };
  for (const [f, s] of Object.entries(b)) out[f] = joinSaw(out[f], s);
  return Object.fromEntries(Object.entries(out).sort(([x], [y]) => (x < y ? -1 : 1)));
}

/** One generation and field of a person's "set aside" (see the file header). */
type DismissItem = { gen: number; field: string; saw: Saw };
/** What setting aside `chosen` records: each chosen cell and what it had seen of its field, joined per generation and field, in a fixed order. */
export function dismissItemsOf(chosen: readonly { field: string; cell: Cell }[]): DismissItem[] {
  const by = new Map<string, DismissItem>();
  for (const { field, cell } of chosen) {
    const gen = cellGeneration(cell), k = `${gen}\u0001${field}`;
    by.set(k, { gen, field, saw: joinSaw(by.get(k)?.saw, sawOf([cell])) });
  }
  return [...by.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, d]) => d);
}

/** What a row's life events and set-asides say, read once per row (store.ts `factsOf`). */
export type GenerationFacts = { life: number; seen: (gen: number) => DeleteHeld; dismissed: readonly DismissItem[] };
/** The write `c` of `field` is ended (see the file header). */
export function isEnded(facts: GenerationFacts, field: string, c: Cell): boolean {
  const gen = cellGeneration(c);
  if (facts.life < 2 * gen) return false;
  const held = facts.seen(gen)[field];
  if (held && sawHolds(held, c)) return true;
  return facts.dismissed.some((d) => d.gen === gen && d.field === field && sawHolds(d.saw, c));
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isSaw = (v: unknown): v is Saw => isRecord(v) && Object.values(v).every((n) => Number.isSafeInteger(n) && (n as number) >= 0);
/** The `DeleteHeld` a permanent delete carries in its `meta.seen` (nothing when it carries none, or not in this form). */
export function heldIn(c: Cell): DeleteHeld {
  const seen = (c.meta as { seen?: unknown } | undefined)?.seen;
  if (!isRecord(seen)) return {};
  return Object.fromEntries(Object.entries(seen).filter((e): e is [string, Saw] => isSaw(e[1])));
}
/** Whether `seen` is a `DeleteHeld` in its stored form (the door: spine/stampedImport.ts): unit name → saw, every name non-empty. */
export const isDeleteHeld = (seen: unknown): seen is DeleteHeld => isRecord(seen) && Object.entries(seen).every(([f, s]) => f.length > 0 && isSaw(s));
/** Per origin, the largest number a delete held of any unit: only to tell whom a late edit is news to (rules/trash.ts), never what is kept. */
export const heldOfAnyUnit = (held: DeleteHeld): Saw => Object.values(held).reduce<Saw>((a, s) => joinSaw(a, s), {});
/** The items a set-aside carries in its `meta.items`. */
export function dismissItemsIn(c: Cell): DismissItem[] {
  const items = (c.meta as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(items)) return [];
  return items.filter((d): d is DismissItem => isRecord(d) && Number.isSafeInteger(d.gen) && (d.gen as number) >= 1 && typeof d.field === "string" && isSaw(d.saw));
}
/**
 * The life events (by dot, sorted) that a set-aside's node held when it set aside cells of these generations and that ended or followed one of them: every `*`
 * event whose life is at least 2·gen of a chosen cell (§2.11 `dismiss` `after`). No merge or view reads it: it is what §2.12 asks of a set-aside before it may be
 * compacted (every node holds these too), and its shape is fixed now so an older set-aside never reads as "depends on nothing".
 */
export function lifeEventsAfter(star: Unit | undefined, items: readonly Pick<DismissItem, "gen">[]): string[] {
  const from = Math.min(...items.map((d) => 2 * d.gen));
  return [...new Set((star ?? []).filter((e) => lifeOfEvent(e) >= from).map((e) => stampKey(e.stamp)))].sort();
}
/** The `meta` a set-aside is written with: its items, and the life events it came after (`lifeEventsAfter`). */
export const dismissMeta = (items: readonly DismissItem[], after: readonly string[]): Json => ({ items: items.map((d) => ({ gen: d.gen, field: d.field, saw: { ...d.saw } })), after: [...after] });
