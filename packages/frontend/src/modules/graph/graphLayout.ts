// Where everything goes on the workspace graph. Pure: no canvas, no storage, no random numbers.
//
// The rule everything here keeps: a box (a folder's blob with its name, a point with its name)
// never covers another and stays on the screen. What was placed last time is passed back in and
// stays where it was unless it is now actually in the way; a box that grew keeps its place and
// its neighbours give way.

import { graphemes } from "@onden/markdown";

export type Area = { width: number; height: number };
export type Spot = { x: number; y: number };
/** A box by its centre. */
export type Box = Spot & { w: number; h: number };

export type Item = {
  id: string;
  w: number;
  h: number;
  /** Where it would like to be; the middle when not given. */
  anchor?: Spot;
  /** Where it was last time. */
  was?: Spot;
  grown?: boolean;
};

const EDGE = 4;
const STEP = 6;

/** Touching (within rounding) is not covering. */
export const overlaps = (a: Box, b: Box) => Math.abs(a.x - b.x) * 2 < a.w + b.w - 0.1 && Math.abs(a.y - b.y) * 2 < a.h + b.h - 0.1;

const within = (item: Item, at: Spot, area: Area): Spot => ({
  x: Math.min(Math.max(at.x, EDGE + item.w / 2), area.width - EDGE - item.w / 2),
  y: Math.min(Math.max(at.y, EDGE + item.h / 2), area.height - EDGE - item.h / 2),
});

/** How far is "closest": in the screen's own proportions (a wide screen fills sideways first), or in pixels
 *  (a round cluster, which `spread` then stretches over both sides of the screen). */
type Nearness = "screen" | "round";

/** The free place closest to `to`; null when there is none. */
function nearestFree(item: Item, to: Spot, area: Area, taken: readonly Box[], nearness: Nearness): Spot | null {
  const maxX = area.width - EDGE - item.w / 2;
  const maxY = area.height - EDGE - item.h / 2;
  let best: Spot | null = null;
  let bestDistance = Infinity;
  const tryAt = (x: number, y: number) => {
    const distance = nearness === "round" ? (x - to.x) ** 2 + (y - to.y) ** 2 : ((x - to.x) / area.width) ** 2 + ((y - to.y) / area.height) ** 2;
    if (distance >= bestDistance) return;
    const box = { x, y, w: item.w, h: item.h };
    if (taken.some((other) => overlaps(box, other))) return;
    best = { x, y };
    bestDistance = distance;
  };
  const start = within(item, to, area);
  if (maxX >= EDGE + item.w / 2 && maxY >= EDGE + item.h / 2) tryAt(start.x, start.y);
  for (let x = EDGE + item.w / 2; x <= maxX; x += STEP) for (let y = EDGE + item.h / 2; y <= maxY; y += STEP) tryAt(x, y);
  return best;
}

/** Places the items in the order given (so give the important ones first), after `fixed`. */
export function packBoxes(items: readonly Item[], area: Area, fixed: readonly Box[] = [], nearness: Nearness = "screen"): { at: Map<string, Spot>; missing: string[] } {
  const at = new Map<string, Spot>();
  const taken: Box[] = [...fixed];
  const missing: string[] = [];
  const put = (item: Item, spot: Spot) => {
    at.set(item.id, spot);
    taken.push({ ...spot, w: item.w, h: item.h });
  };
  const free = (item: Item, spot: Spot) => !taken.some((other) => overlaps({ ...spot, w: item.w, h: item.h }, other));
  const fits = (item: Item) => item.w <= area.width - 2 * EDGE && item.h <= area.height - 2 * EDGE;
  const moving: Item[] = [];
  // What grew holds its ground first, then everything nothing is in the way of; only the rest moves.
  for (const grown of [true, false]) {
    for (const item of items) {
      if (!item.was || !!item.grown !== grown) continue;
      const spot = within(item, item.was, area);
      if (fits(item) && free(item, spot)) put(item, spot);
      else moving.push(item);
    }
  }
  const middle = { x: area.width / 2, y: area.height / 2 };
  for (const item of [...moving, ...items.filter((i) => !i.was)]) {
    const spot = fits(item) ? nearestFree(item, item.was ?? item.anchor ?? middle, area, taken, nearness) : null;
    if (spot) put(item, spot);
    else missing.push(item.id);
  }
  return { at, missing };
}

/** As far as a lone group is pushed from the middle: past this the screen's edge stops it first. */
const MOST_SPREAD = 8;

/** A fresh cluster around the middle, pushed outwards to use the screen's shape. Scaling every centre
 *  away from the middle by the same factor (at least 1) cannot make two boxes meet. */
function spread(items: readonly Item[], at: Map<string, Spot>, area: Area): Map<string, Spot> {
  const middle = { x: area.width / 2, y: area.height / 2 };
  const factor = (axis: "x" | "y", size: "w" | "h", length: number) => Math.max(1, Math.min(MOST_SPREAD, ...items.flatMap((item) => {
    const off = Math.abs((at.get(item.id)?.[axis] ?? middle[axis]) - middle[axis]);
    return off > 1 ? [(length / 2 - EDGE - item[size] / 2) / off] : [];
  })));
  const fx = factor("x", "w", area.width);
  const fy = factor("y", "h", area.height);
  return new Map([...at].map(([id, p]) => [id, { x: middle.x + (p.x - middle.x) * fx, y: middle.y + (p.y - middle.y) * fy }]));
}

// ── Text ─────────────────────────────────────────────────────────────────────

/** A generous width of `text` at `px`: full-width letters take a whole em. */
export function textWidth(text: string, px: number): number {
  let ems = 0;
  for (const c of text) ems += c.codePointAt(0)! > 0x2e7f ? 1 : /[MWmw@%]/.test(c) ? 0.95 : /[A-Z0-9#&]/.test(c) ? 0.72 : 0.6;
  return ems * px;
}

const NOT_FIRST = /^[)\]}）］｝」』】》〉〕,.!?:;%，。、！？：；％…]/;

/** `name` on one line, or on two when it does not fit one; only what two lines cannot hold is cut. */
export function wrapName(name: string, px: number, max: number): string[] {
  if (textWidth(name, px) <= max) return [name];
  const letters = graphemes(name);
  let end = 1;
  while (end < letters.length - 1 && textWidth(letters.slice(0, end + 1).join(""), px) <= max) end++;
  const rest = (at: number) => letters.slice(at).join("").trimStart();
  /** The second line neither starts with punctuation that closes what is before it, nor is one letter. */
  const reads = (at: number) => !NOT_FIRST.test(rest(at)) && graphemes(rest(at)).length > 1;
  // Between words where the first line has a space to break at; else one letter or more is taken down with the rest.
  const space = letters.slice(0, end + 1).lastIndexOf(" ");
  let cut = space > 0 && reads(space) ? space : end;
  while (cut > 1 && !reads(cut)) cut--;
  return [letters.slice(0, cut).join("").trimEnd(), fitText(rest(cut), px, max)];
}

/** `text`, cut with 「…」 to fit `max`. */
export function fitText(text: string, px: number, max: number): string {
  if (textWidth(text, px) <= max) return text;
  const letters = graphemes(text);
  while (letters.length > 1 && textWidth(`${letters.join("")}…`, px) > max) letters.pop();
  return `${letters.join("")}…`;
}

// ── Blobs ────────────────────────────────────────────────────────────────────

/** Distance between points, largest first: the largest at which everything fits is used. */
const SPACINGS = [48, 38, 30, 24, 18, 15.5, 13.5, 11.5, 10, 8.5, 7.5, 6.4, 5.6, 4.8, 4, 3.2, 2.6, 2, 1.5, 1];
/** A new picture takes a size whose boxes cover at most this much of the screen, so there is room to grow. */
const ROOM = 0.42;
/** No blob is wider than this much of the screen's shorter side. */
const WIDEST = 0.5;
const RIM = 6;
const PAD = 8;
/** The longest a folder's name is written, in ems. */
const BLOB_NAME_EMS = 7;

export type Blob = { id: string; name: string; span: number };
type PlacedBlob = Spot & { r: number; lines: string[]; box: Box };

export type BlobMemory = { spacing: number; at: Record<string, [number, number, number]>; merged?: string[] };

const SCALE_SLACK = 1.04;

/** What was placed on a screen of one size, carried to another: the same arrangement, stretched. */
export function scaleMemory(memory: BlobMemory, sx: number, sy: number): BlobMemory {
  const size = Math.min(sx, sy);
  // A few pixels narrower keeps the spacing: the boxes' padding takes the difference.
  const spacing = SPACINGS.find((s) => s <= memory.spacing * size * SCALE_SLACK + 0.01) ?? SPACINGS.at(-1)!;
  return {
    ...memory, spacing,
    at: Object.fromEntries(Object.entries(memory.at).map(([id, [x, y, r]]) => [id, [x * sx, y * sy, r * size]])),
  };
}

type BlobLayout = {
  spacing: number;
  at: Map<string, PlacedBlob>;
  /** There was a memory, and no room to keep it: the page was laid out from nothing. */
  repacked: boolean;
  /** Blobs there was no room for: they are inside the one under `moreId`. */
  merged: string[];
  memory: BlobMemory;
};

/** A blob's radius: `span` is the number of points drawn in it; with none it is a small disc. */
const radiusOf = (span: number, spacing: number) => spacing * Math.sqrt(span) + RIM;
/** Height of one line of a name, in ems. */
export const LINE_EMS = 1.4;

function boxOf(blob: Blob, spacing: number, px: number) {
  const r = radiusOf(blob.span, spacing);
  const lines = wrapName(blob.name, px, BLOB_NAME_EMS * px);
  return { r, lines, w: Math.max(2 * r, ...lines.map((l) => textWidth(l, px))) + PAD, h: 2 * r + px * LINE_EMS * lines.length + PAD };
}

function tryBlobs(blobs: readonly Blob[], area: Area, spacing: number, px: number, was: BlobMemory["at"], fixed: readonly Box[], yielding = false) {
  const boxes = new Map(blobs.map((b) => [b.id, boxOf(b, spacing, px)]));
  // Largest first; ids settle ties, so the same blobs are always placed the same way.
  const order = [...blobs].sort((a, b) => b.span - a.span || a.id.localeCompare(b.id));
  const crowded = !Object.keys(was).length && spacing > SPACINGS.at(-1)!
    && ([...boxes.values()].reduce((sum, b) => sum + b.w * b.h, 0) > ROOM * area.width * area.height
      || [...boxes.values()].some((b) => 2 * b.r > WIDEST * Math.min(area.width, area.height)));
  // Boxes that add up to more than the screen cannot fit: not worth looking for places.
  if (crowded || [...boxes.values()].reduce((sum, b) => sum + b.w * b.h, 0) > area.width * area.height) return null;
  const items: Item[] = order.map((b) => {
    const { w, h, r } = boxes.get(b.id)!;
    const old = was[b.id];
    return { id: b.id, w, h, ...(old ? { was: { x: old[0], y: old[1] }, grown: !yielding && r > old[2] + 0.01 } : {}) };
  });
  const placed = packBoxes(items, area, fixed, "round");
  if (placed.missing.length) return null;
  const at = items.some((i) => i.was) || fixed.length ? placed.at : spread(items, placed.at, area);
  return new Map(order.map((b) => {
    const { r, lines, w, h } = boxes.get(b.id)!;
    const c = at.get(b.id)!;
    return [b.id, { x: c.x, y: c.y - h / 2 + PAD / 2 + r, r, lines, box: { x: c.x, y: c.y, w, h } }] as const;
  }));
}

/**
 * The blobs of one page. When there are so many that they do not fit even with the points closest
 * together, the smallest are put into one more blob (`more`), until the rest fit.
 */
export function layoutBlobs(
  blobs: readonly Blob[], area: Area, px: number, more: { id: string; name: string },
  memory?: BlobMemory, fixed: readonly Box[] = [],
): BlobLayout {
  const bySize = [...blobs].sort((a, b) => b.span - a.span || a.id.localeCompare(b.id));
  const from = Math.max(0, SPACINGS.indexOf(memory?.spacing ?? SPACINGS[0]));
  const attempt = (merged: readonly Blob[], spacings: readonly number[], was: BlobMemory["at"]): BlobLayout | null => {
    const inside = new Set(merged.map((b) => b.id));
    const shown: Blob[] = merged.length
      ? [...bySize.filter((b) => !inside.has(b.id)), { id: more.id, name: more.name, span: merged.reduce((n, b) => n + b.span, 0) }]
      : bySize;
    for (const spacing of spacings) {
      const remembering = Object.keys(was).length > 0;
      // The one that grew keeps its place; failing that it may move too.
      const kept = tryBlobs(shown, area, spacing, px, was, fixed)
        ?? (remembering ? tryBlobs(shown, area, spacing, px, was, fixed, true) : null);
      // Old places can leave the free room in pieces too small to use: start again from nothing.
      const at = kept ?? (remembering ? tryBlobs(shown, area, spacing, px, {}, fixed) : null);
      if (!at) continue;
      return {
        spacing, at, merged: merged.map((b) => b.id), repacked: remembering && !kept,
        memory: {
          spacing, at: Object.fromEntries([...at].map(([id, b]) => [id, [b.box.x, b.box.y, b.r]])),
          ...(merged.length ? { merged: merged.map((b) => b.id) } : {}),
        },
      };
    }
    return null;
  };
  // Last time's choice of what is inside `more`, while it still fits.
  if (memory?.merged) {
    const kept = new Set(memory.merged);
    const known = memory.at;
    const merged = bySize.filter((b) => kept.has(b.id) || !known[b.id]);
    const same = attempt(merged, SPACINGS.slice(from), known);
    if (same) return same;
  }
  for (let keep = bySize.length; ; keep = Math.floor(keep * 0.8)) {
    const merged = bySize.slice(keep);
    const found = attempt(merged, merged.length ? SPACINGS.slice(-2) : SPACINGS.slice(from), memory?.at ?? {});
    if (found) return found;
    if (keep === 0) return { spacing: 1, at: new Map(), repacked: false, merged: bySize.map((b) => b.id), memory: { spacing: 1, at: {} } };
  }
}
