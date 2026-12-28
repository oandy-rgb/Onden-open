// The buttons, the picture and the handles of a selected picture as convex polygons, for the tests of where the buttons go.
import { handleShifts } from "../lib/pageImages";

export type Box = { x: number; y: number; w: number; h: number; rot?: number };
export type P = { x: number; y: number };
export type Page = { width: number; height: number };

export const turned = (box: Box, lx: number, ly: number): P => {
  const a = ((box.rot ?? 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  return { x: box.x + box.w / 2 + lx * cos - ly * sin, y: box.y + box.h / 2 + lx * sin + ly * cos };
};
export const square = (box: Box, lx: number, ly: number, hw: number, hh: number, shift = { x: 0, y: 0 }): P[] =>
  [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => turned(box, lx + shift.x + x!, ly + shift.y + y!));
export const pictureOf = (box: Box) => square(box, 0, 0, box.w / 2, box.h / 2);

/** The 44 × 44 touch areas, where PageImageLayer.css puts them. */
export function handlesOf(box: Box, small: boolean, page: Page): P[][] {
  const out = small ? 14 : 0, x = box.w / 2 + out, y = box.h / 2 + out;
  const shifts = handleShifts(box, small, page);
  return [
    square(box, -x, -y, 22, 22, shifts.nw), square(box, x, -y, 22, 22, shifts.ne),
    square(box, -x, y, 22, 22, shifts.sw), square(box, x, y, 22, 22, shifts.se),
    square(box, 0, box.h / 2 + (small ? 46 : 30), 22, 22, shifts.turn),
  ];
}

/** The gap between two convex polygons (0 when they meet). */
export function gap(a: P[], b: P[]): number {
  let separated = false;
  for (const poly of [a, b]) for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!, len = Math.hypot(q.x - p.x, q.y - p.y);
    const along = (v: P) => (v.x * (q.y - p.y) - v.y * (q.x - p.x)) / len;
    const as = a.map(along), bs = b.map(along);
    if (Math.min(...as) > Math.max(...bs) - 1e-6 || Math.min(...bs) > Math.max(...as) - 1e-6) separated = true;
  }
  if (!separated) return 0;
  const toSegment = (v: P, p: P, q: P) => {
    const dx = q.x - p.x, dy = q.y - p.y, t = Math.max(0, Math.min(1, ((v.x - p.x) * dx + (v.y - p.y) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(v.x - p.x - t * dx, v.y - p.y - t * dy);
  };
  return Math.min(...[[a, b], [b, a]].flatMap(([from, to]) => from!.flatMap((v) => to!.map((p, i) => toSegment(v, p, to![(i + 1) % to!.length]!)))));
}

export const buttonsAt = (at: P, count: 1 | 2): P[] => {
  const hw = count === 2 ? 46 : 22;
  return [{ x: at.x - hw, y: at.y - 22 }, { x: at.x + hw, y: at.y - 22 }, { x: at.x + hw, y: at.y + 22 }, { x: at.x - hw, y: at.y + 22 }];
};
