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

/** What the two buttons of a selected picture take, and their distance from the handles (px). */
const ACTIONS = { w: 92, h: 44, gap: 4 };

/** Where the buttons of a selected picture go, in px of the page (`box`: the picture as laid out, before its turn): above everything that can be
 *  taken hold of; with no room there beside it, right then left; a picture as wide as the page at its top has them under it. Always on the page. */
export function actionsPlace(box: Rect & { rot?: number }, small: boolean, pageWidth: number): { right: number; top: number } {
  const reach = HANDLE_REACH[small ? "small" : "plain"];
  const a = ((box.rot ?? 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a), halfW = box.w / 2, halfH = box.h / 2;
  const across = halfW + reach.corner, up = halfH + reach.corner, down = halfH + reach.turn;
  const held = [[-across, -up], [across, -up], [-across, up], [across, up], [-22, down], [22, down]]
    .map(([x, y]) => ({ x: box.x + halfW + x! * cos - y! * sin, y: box.y + halfH + x! * sin + y! * cos }));
  const xs = held.map((p) => p.x), ys = held.map((p) => p.y);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const seen = turnedBounds(box);
  // Lined up with the picture's right side, held on the page.
  const lined = Math.max(0, pageWidth - Math.max(ACTIONS.w, Math.min(pageWidth, seen.maxX)));
  const room = ACTIONS.w + ACTIONS.gap;
  if (top >= ACTIONS.h + ACTIONS.gap) return { right: lined, top: top - ACTIONS.h - ACTIONS.gap };
  const level = Math.max(0, seen.minY);
  if (pageWidth - right >= room) return { right: pageWidth - right - room, top: level };
  if (left >= room) return { right: pageWidth - left + ACTIONS.gap, top: level };
  return { right: lined, top: bottom + ACTIONS.gap };
}
