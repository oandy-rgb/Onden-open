// Where a picture goes and how it changes size, in page units. Pure.

import { PAGE_IMAGE_DEFAULT_WIDTH, PAGE_IMAGE_MIN_SIDE, turnedBounds } from "@onden/markdown/page-images";

export type Rect = { x: number; y: number; w: number; h: number };
export type Corner = "nw" | "ne" | "sw" | "se";

/** The size a newly inserted picture gets: its own proportions, a comfortable
 *  width (never wider than the page, never tiny), and not taller than `maxHeight`.
 *  `natural` is null when the picture's size could not be read: 4:3. */
export function insertedSize(natural: { width: number; height: number } | null, pageWidth: number, maxHeight: number): { w: number; h: number } {
  const ratio = natural && natural.width > 0 && natural.height > 0 ? natural.width / natural.height : 4 / 3;
  let w = Math.min(PAGE_IMAGE_DEFAULT_WIDTH, pageWidth);
  if (natural && natural.width > 0) w = Math.min(w, natural.width); // a small picture is not blown up
  w = Math.max(PAGE_IMAGE_MIN_SIDE, w);
  if (w / ratio > maxHeight) w = Math.max(PAGE_IMAGE_MIN_SIDE, maxHeight * ratio);
  return { w, h: Math.max(PAGE_IMAGE_MIN_SIDE, w / ratio) };
}

/** The part of the page that is on screen, in page units: its top and height.
 *  `view` is the scrolling area and `page` the sheet, both as client rects;
 *  `pageWidth` is the sheet's width in page units. A page that is not on screen
 *  at all (or has no size yet) gives its top part. */
export function visiblePageBand(
  view: { top: number; bottom: number },
  page: { top: number; bottom: number; width: number },
  pageWidth: number,
): { top: number; height: number } {
  const scale = page.width > 0 ? page.width / pageWidth : 1;
  const top = Math.max(view.top, page.top), bottom = Math.min(view.bottom, page.bottom);
  if (!(bottom > top)) return { top: 0, height: Math.min(view.bottom - view.top, page.bottom - page.top) / scale || 0 };
  return { top: (top - page.top) / scale, height: (bottom - top) / scale };
}

/** The top-left that centres a `w` × `h` picture on the visible part of the
 *  page (`view`), kept on the page (`pageHeight`: its length so far). */
export function centeredIn(view: { top: number; height: number }, size: { w: number; h: number }, pageWidth: number, pageHeight = Infinity): { x: number; y: number } {
  return {
    x: Math.max(0, (pageWidth - size.w) / 2),
    y: Math.max(0, Math.min(pageHeight - size.h, view.top + (view.height - size.h) / 2)),
  };
}

/** `rect` moved by (dx, dy), what is seen of it (turned `rot`) kept on the page: within its width, below its top
 *  and (when the page's length is known) above its bottom edge. */
export function moved(rect: Rect & { rot?: number }, dx: number, dy: number, pageWidth: number, pageHeight = Infinity): Rect {
  const x = rect.x + dx, y = rect.y + dy, box = turnedBounds({ ...rect, x, y });
  return {
    x: x + Math.max(-box.minX, Math.min(0, pageWidth - box.maxX)),
    y: y + Math.max(-box.minY, Math.min(0, pageHeight - box.maxY)),
    w: rect.w, h: rect.h,
  };
}

/** `rect` resized by dragging `corner` by (dx, dy): the opposite corner stays
 *  put and the proportions are kept. The drag counts along both sides (half
 *  from each), so a diagonal pull feels like what the corner does. */
export function resizedFromCorner(rect: Rect, corner: Corner, dx: number, dy: number, pageWidth: number, pageHeight = Infinity): Rect {
  const sx = corner.endsWith("e") ? 1 : -1;
  const sy = corner.startsWith("s") ? 1 : -1;
  const ratio = rect.w / rect.h;
  const wanted = rect.w + (sx * dx + sy * dy * ratio) / 2;
  const right = rect.x + rect.w, bottom = rect.y + rect.h;
  // As wide as the page allows from the fixed corner, and no smaller than a side may be.
  const room = Math.min(sx > 0 ? pageWidth - rect.x : right, sy > 0 ? (pageHeight - rect.y) * ratio : Infinity);
  const minW = Math.max(PAGE_IMAGE_MIN_SIDE, PAGE_IMAGE_MIN_SIDE * ratio);
  const w = Math.max(minW, Math.min(room, wanted));
  const h = w / ratio;
  return { w, h, x: sx > 0 ? rect.x : right - w, y: sy > 0 ? rect.y : Math.max(0, bottom - h) };
}

/** The part of the page that is on screen, in page units, across and down (a page zoomed in and scrolled sideways shows only part of its width).
 *  `view` is the scrolling area and `page` the sheet, both as client rects; a sheet that is not on screen gives its top left. */
export function visiblePageRect(
  view: { top: number; bottom: number; left: number; right: number },
  page: { top: number; bottom: number; left: number; width: number },
  pageWidth: number,
): Rect {
  const scale = page.width > 0 ? page.width / pageWidth : 1;
  const left = Math.max(view.left, page.left), right = Math.min(view.right, page.left + page.width);
  const down = visiblePageBand(view, page, pageWidth);
  return right > left
    ? { x: (left - page.left) / scale, y: down.top, w: (right - left) / scale, h: down.height }
    : { x: 0, y: down.top, w: Math.min(view.right - view.left, page.width) / scale, h: down.height };
}

/** `rect`, turned `rot` degrees about its middle, resized by dragging `corner` by (dx, dy) on the screen: the drag counts along the turned sides and
 *  the opposite corner stays where it is. Upright: resizedFromCorner, which also keeps it on the page. */
export function resizedTurned(rect: Rect, rot: number | undefined, corner: Corner, dx: number, dy: number, pageWidth: number, pageHeight = Infinity): Rect {
  if (!rot) return resizedFromCorner(rect, corner, dx, dy, pageWidth, pageHeight);
  const a = (rot * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const FAR = 1e6; // far from every edge: a turned picture is not held to the page while it is sized
  const next = resizedFromCorner({ ...rect, x: FAR, y: FAR }, corner, dx * cos + dy * sin, -dx * sin + dy * cos, 3 * FAR, Infinity);
  const ox = next.x + next.w / 2 - (FAR + rect.w / 2), oy = next.y + next.h / 2 - (FAR + rect.h / 2);
  return { w: next.w, h: next.h, x: rect.x + rect.w / 2 + ox * cos - oy * sin - next.w / 2, y: rect.y + rect.h / 2 + ox * sin + oy * cos - next.h / 2 };
}

/** The turn (degrees clockwise, 0 = upright) that points the handle under a picture at (dx, dy) from its middle, settling on a multiple of 45°. */
export function turnToward(dx: number, dy: number): number {
  const degrees = (Math.atan2(-dx, dy) * 180) / Math.PI;
  const near = Math.round(degrees / 45) * 45;
  return ((Math.abs(degrees - near) <= 5 ? near : Math.round(degrees)) % 360 + 360) % 360;
}

/** How far a selected picture's handles reach out of its box, in px (PageImageLayer.css keeps to the same): the corner ones, and past the bottom
 *  the turn handle. A small box pushes them further out. */
const HANDLE_REACH = { small: { corner: 36, turn: 68 }, plain: { corner: 22, turn: 52 } };
/** A handle's middle stays at least this far inside the paper (px): its whole dot shows, and a finger can take it. */
const HANDLE_INSET = 8;

/** How far to move each handle of a selected picture so none hangs off the page, where the frame around the page would cut it off (px, in the
 *  turned box's own directions; absent: it is fine where it is). `box`: the picture as laid out, before its turn. */
export function handleShifts(box: Rect & { rot?: number }, small: boolean, page: { width: number; height: number }): Partial<Record<Corner | "turn", { x: number; y: number }>> {
  const a = ((box.rot ?? 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a), halfW = box.w / 2, halfH = box.h / 2;
  const reach = HANDLE_REACH[small ? "small" : "plain"];
  const out = reach.corner - HANDLE_REACH.plain.corner, x = halfW + out, y = halfH + out;
  const middles = { nw: [-x, -y], ne: [x, -y], sw: [-x, y], se: [x, y], turn: [0, halfH + reach.turn - HANDLE_REACH.plain.corner] } as const;
  const shifts: Partial<Record<Corner | "turn", { x: number; y: number }>> = {};
  for (const [name, [lx, ly]] of Object.entries(middles) as Array<[Corner | "turn", readonly [number, number]]>) {
    const px = box.x + halfW + lx * cos - ly * sin, py = box.y + halfH + lx * sin + ly * cos;
    const dx = Math.max(HANDLE_INSET, Math.min(page.width - HANDLE_INSET, px)) - px;
    const dy = Math.max(HANDLE_INSET, Math.min(page.height - HANDLE_INSET, py)) - py;
    if (dx || dy) shifts[name] = { x: dx * cos + dy * sin, y: dy * cos - dx * sin };
  }
  return shifts;
}

/** A button of a selected picture: how large it is taken to be (a finger's size; drawn smaller for a mouse, in the middle of it), and the space
 *  between two, to the picture and to its handles (px). */
const BUTTON = { side: 44, gap: 4 };
/** Places this much farther from the picture than the nearest one count as near: among them the buttons stay where they were. */
const SLACK = 8;

type Point = { x: number; y: number };
/** A convex polygon, wound one way (hull). */
type Shape = Point[];

/** The convex hull of `points`, anticlockwise on a y-up sheet. */
function hull(points: Point[]): Shape {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length > 1 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}
const cross = (a: Point, b: Point, p: Point) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
const edges = (shape: Shape): Array<[Point, Point]> => shape.map((p, i) => [p, shape[(i + 1) % shape.length]!]);
const within = (shape: Shape, p: Point) => edges(shape).every(([a, b]) => cross(a, b, p) > 1e-6 * Math.hypot(b.x - a.x, b.y - a.y));

/** The point of the segment a–b nearest to `p`. */
function onSegment(p: Point, [a, b]: [Point, Point]): Point {
  const dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return { x: a.x + t * dx, y: a.y + t * dy };
}
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Where two segments cross, or null. */
function crossing([a, b]: [Point, Point], [c, d]: [Point, Point]): Point | null {
  const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den, u = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) } : null;
}

/** The corners of a `hw`×`hh` half-sized rectangle at (lx, ly) of `box`'s own directions, turned with it. */
function turnedRect(box: Rect & { rot?: number }, lx: number, ly: number, hw: number, hh: number): Point[] {
  const a = ((box.rot ?? 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a), cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => ({ x: cx + (lx + x!) * cos - (ly + y!) * sin, y: cy + (lx + x!) * sin + (ly + y!) * cos }));
}

/** The touch areas of the handles of a selected picture, where handleShifts puts them. */
function handleAreas(box: Rect & { rot?: number }, small: boolean, page: { width: number; height: number }): Point[][] {
  const reach = HANDLE_REACH[small ? "small" : "plain"], half = HANDLE_REACH.plain.corner;
  const x = box.w / 2 + reach.corner - half, y = box.h / 2 + reach.corner - half;
  const shifts = handleShifts(box, small, page);
  const at = [["nw", -x, -y], ["ne", x, -y], ["sw", -x, y], ["se", x, y], ["turn", 0, box.h / 2 + reach.turn - half]] as const;
  return at.map(([name, lx, ly]) => turnedRect(box, lx + (shifts[name]?.x ?? 0), ly + (shifts[name]?.y ?? 0), half, half));
}

/** The middle, inside `room`, nearest to the picture at which the buttons meet none of `taken`; among the near ones, the nearest to `want`.
 *  The shapes are already widened by half the buttons, so a middle stands for the buttons. Null: there is no such place. */
function nearestClear(room: Rect, taken: Shape[], picture: Shape, want: Point): Point | null {
  if (room.w < 0 || room.h < 0) return null;
  const walls: Shape = turnedRect(room, 0, 0, room.w / 2, room.h / 2);
  const lines = [walls, ...taken].flatMap(edges);
  const aims = [want, ...picture];
  const found: Point[] = [want];
  lines.forEach((line, i) => {
    found.push(line[0], ...aims.map((aim) => onSegment(aim, line)));
    for (let j = i + 1; j < lines.length; j++) { const p = crossing(line, lines[j]!); if (p) found.push(p); }
  });
  const clear = found
    .filter((p) => p.x >= room.x - 1e-6 && p.x <= room.x + room.w + 1e-6 && p.y >= room.y - 1e-6 && p.y <= room.y + room.h + 1e-6 && !taken.some((shape) => within(shape, p)))
    .map((p) => ({ p, far: within(picture, p) ? 0 : Math.min(...edges(picture).map((edge) => apart(p, onSegment(p, edge)))) }));
  const nearest = Math.min(...clear.map((c) => c.far));
  return clear.filter((c) => c.far <= nearest + SLACK).sort((a, b) => apart(a.p, want) - apart(b.p, want))[0]?.p ?? null;
}

/** Where the middle of the `count` buttons of a selected picture goes, in px of the page (`box`: the picture as laid out, before its turn):
 *  as near the picture as it is seen as they fit, clear of it and of every handle, wholly on the paper and in `visible` (the part of the page on
 *  screen; null: unknown). A picture that fills the screen has them over it. `keep`: where they were, from the picture's middle, so that they
 *  follow a picture being dragged or turned and do not swap sides; without it, above its right side. */
export function actionsPlace(
  box: Rect & { rot?: number }, small: boolean, page: { width: number; height: number }, visible: Rect | null, count: number, keep?: Point,
): Point {
  const hw = (count * BUTTON.side + (count - 1) * BUTTON.gap) / 2, hh = BUTTON.side / 2;
  const widened = (points: Point[]) => hull(points.flatMap((p) => [-1, 1].flatMap((i) => [-1, 1].map((j) => ({ x: p.x + i * hw, y: p.y + j * hh })))));
  const grown = (points: Point[]) => hull(points.flatMap((p) => [-1, 1].flatMap((i) => [-1, 1].map((j) => ({ x: p.x + i * (hw + BUTTON.gap), y: p.y + j * (hh + BUTTON.gap) })))));
  const outline = turnedRect(box, 0, 0, box.w / 2, box.h / 2);
  const picture = widened(outline), pictureRoom = grown(outline), handles = handleAreas(box, small, page).map(grown);
  const seen = turnedBounds(box);
  const want = keep
    ? { x: box.x + box.w / 2 + keep.x, y: box.y + box.h / 2 + keep.y }
    : { x: seen.maxX - hw, y: seen.minY - hh - BUTTON.gap };
  const roomIn = (area: Rect): Rect => {
    const left = Math.max(0, area.x), top = Math.max(0, area.y);
    return { x: left + hw, y: top + hh, w: Math.min(page.width, area.x + area.w) - left - 2 * hw, h: Math.min(page.height, area.y + area.h) - top - 2 * hh };
  };
  const paper = roomIn({ x: 0, y: 0, w: page.width, h: page.height });
  // A picture scrolled wholly out of sight keeps its buttons by it.
  const onScreen = visible && seen.maxX > visible.x && seen.minX < visible.x + visible.w && seen.maxY > visible.y && seen.minY < visible.y + visible.h;
  const rooms = onScreen ? [roomIn(visible), paper] : [paper];
  for (const room of rooms) {
    const found = nearestClear(room, [pictureRoom, ...handles], picture, want) ?? nearestClear(room, handles, picture, want);
    if (found) return found;
  }
  return { x: Math.max(paper.x, Math.min(paper.x + paper.w, want.x)), y: Math.max(paper.y, Math.min(paper.y + paper.h, want.y)) };
}
