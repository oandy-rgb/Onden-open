// The numbers a parent line is drawn from (lib/parentEdgePath): when a child gets a trunk
// and how lines meeting one side of a card spread. Kept free of the flow library so the
// layout code that decides sides can use it without loading the board's drawing code.

/** Least horizontal run for the trunk shape; closer cards use the plain polyline. */
const TRUNK_MIN_RUN = 24;
/** Space between two lines that meet the same side of a card. */
const SLOT_STEP = 14;
const SLOT_SPAN = 56;

/** Whether a child whose left edge is at `childLeft` is drawn with a trunk from a parent ending at `parentRight`. */
export const hasTrunk = (parentRight: number, childLeft: number): boolean => childLeft - parentRight >= TRUNK_MIN_RUN;

/** Where along its side the `index`-th of `count` lines meets a card, relative to the side's middle. */
export function slotOffset(index: number, count: number): number {
  if (count <= 1) return 0;
  const step = Math.min(SLOT_STEP, SLOT_SPAN / (count - 1));
  return (index - (count - 1) / 2) * step;
}

export type EdgeSlot = { index: number; count: number };

