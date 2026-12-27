// The white edge of a cut-out sticker (placedSticker.ts, its only caller): the outline around what the sticker shows, as one vector path, so every
// place that draws a placed sticker (page, export, published site, an `<img>`) gets the same picture in every browser engine. No SVG filter: they
// differ between engines and are slow. Pure: no DOM; a picture's transparency is handed in (PictureCover), because only a host can decode it.
//
// How: what the sticker shows is laid on a grid (lines and words as distances to their strokes, a picture as its opaque pixels or its rectangle),
// grown by the edge's width, closed over small gaps, holes filled, and the border traced. All distances are PAGE units, so the edge is equally
// thick however big the sticker is. Its bytes are never stored.

/** A picture's opaque pixels, shrunk (any size keeping its proportions): `alpha[y * w + x]`, 0–255. */
export type PictureCover = { w: number; h: number; alpha: Uint8Array };

/** How wide the edge is (page units; a handwriting page is 1000 across). */
export const STICKER_EDGE_WIDTH = 10;
/** Gaps up to about twice this, beyond what the edge itself bridges, are closed. */
const GAP = 12;
/** Room the shadow takes beyond the edge. */
export const STICKER_EDGE_SHADOW = 7;
const SHADOW_DROP = 2;
const MIN_CELL = 1.5;
const MAX_CELLS_ACROSS = 320;
const OPAQUE = 96;

/** What the edge goes around, in page units from the sticker's own top-left corner. */
export type EdgeShape = {
  /** Lines with their half width; a single point is a line of one. */
  lines: Array<{ points: ReadonlyArray<readonly [number, number] | readonly number[]>; radius: number }>;
  /** Pictures with transparency, stretched into their rectangle. (An opaque one is its outline in `lines`.) */
  covers: Array<{ x: number; y: number; w: number; h: number; cover: PictureCover }>;
};

/** The outline: an SVG path in the same page units (closed loops), and the box around it; null when there is nothing to go around. */
export type EdgeOutline = { d: string; minX: number; minY: number; maxX: number; maxY: number };

/** For every cell, the nearest of the seeded points (`fx`, `fy`, less `fr`), carried across the grid in two sweeps (dead reckoning). */
class Field {
  readonly dist: Float32Array;
  private readonly fx: Float32Array;
  private readonly fy: Float32Array;
  private readonly fr: Float32Array;
  constructor(readonly cols: number, readonly rows: number, private readonly cell: number) {
    const n = cols * rows;
    this.dist = new Float32Array(n).fill(Infinity);
    this.fx = new Float32Array(n);
    this.fy = new Float32Array(n);
    this.fr = new Float32Array(n);
  }

  /** Cell (i, j) may be nearer to (x, y) with radius r than to what it has. Coordinates are from the grid's origin. */
  offer(i: number, j: number, x: number, y: number, r: number): void {
    const at = j * this.cols + i;
    const dx = i * this.cell - x, dy = j * this.cell - y;
    const d = Math.sqrt(dx * dx + dy * dy) - r;
    if (d < this.dist[at]!) { this.dist[at] = d; this.fx[at] = x; this.fy[at] = y; this.fr[at] = r; }
  }

  sweep(): void {
    const { cols, rows } = this;
    const take = (i: number, j: number, ni: number, nj: number) => {
      if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) return;
      const from = nj * cols + ni;
      if (this.dist[from] !== Infinity) this.offer(i, j, this.fx[from]!, this.fy[from]!, this.fr[from]!);
    };
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) { take(i, j, i - 1, j); take(i, j, i, j - 1); take(i, j, i - 1, j - 1); take(i, j, i + 1, j - 1); }
      for (let i = cols - 1; i >= 0; i--) take(i, j, i + 1, j);
    }
    for (let j = rows - 1; j >= 0; j--) {
      for (let i = cols - 1; i >= 0; i--) { take(i, j, i + 1, j); take(i, j, i, j + 1); take(i, j, i + 1, j + 1); take(i, j, i - 1, j + 1); }
      for (let i = 0; i < cols; i++) take(i, j, i - 1, j);
    }
  }
}

/** The mask at (u, v) in its own pixels, between their centres: a slanted border stays straight instead of a staircase. */
function sample({ w, h, alpha }: PictureCover, u: number, v: number): number {
  const x = Math.max(0, Math.min(w - 1, u - 0.5)), y = Math.max(0, Math.min(h - 1, v - 0.5));
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const right = Math.min(w - 1, i + 1), down = Math.min(h - 1, j + 1);
  const top = alpha[j * w + i]! * (1 - fx) + alpha[j * w + right]! * fx;
  const bottom = alpha[down * w + i]! * (1 - fx) + alpha[down * w + right]! * fx;
  return top * (1 - fy) + bottom * fy;
}

export function stickerEdgeOutline({ lines, covers }: EdgeShape): EdgeOutline | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x: number, y: number, r: number) => {
    minX = Math.min(minX, x - r); minY = Math.min(minY, y - r); maxX = Math.max(maxX, x + r); maxY = Math.max(maxY, y + r);
  };
  for (const line of lines) for (const p of line.points) grow(p[0]!, p[1]!, line.radius);
  for (const c of covers) { grow(c.x, c.y, 0); grow(c.x + c.w, c.y + c.h, 0); }
  if (!(maxX >= minX && maxY >= minY) || !Number.isFinite(maxX - minX + maxY - minY)) return null;

  const cell = Math.max(MIN_CELL, Math.max(maxX - minX, maxY - minY) / MAX_CELLS_ACROSS);
  const margin = STICKER_EDGE_WIDTH + GAP + 3 * cell;
  const x0 = minX - margin, y0 = minY - margin;
  const cols = Math.ceil((maxX + margin - x0) / cell) + 1, rows = Math.ceil((maxY + margin - y0) / cell) + 1;
  const content = new Field(cols, rows, cell);

  // Lines: the cells close by get their exact distance; the sweep carries it outwards.
  const stamp = (ax: number, ay: number, bx: number, by: number, r: number) => {
    const reach = r + 1.5 * cell;
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach) / cell)), i1 = Math.min(cols - 1, Math.ceil((Math.max(ax, bx) + reach) / cell));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by) - reach) / cell)), j1 = Math.min(rows - 1, Math.ceil((Math.max(ay, by) + reach) / cell));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const t = len > 0 ? Math.max(0, Math.min(1, ((i * cell - ax) * dx + (j * cell - ay) * dy) / len)) : 0;
        const x = ax + t * dx, y = ay + t * dy;
        const ex = i * cell - x, ey = j * cell - y;
        if (ex * ex + ey * ey <= reach * reach) content.offer(i, j, x, y, r);
      }
    }
  };
  for (const { points, radius } of lines) {
    if (points.length === 0) continue;
    let ax = points[0]![0]! - x0, ay = points[0]![1]! - y0;
    for (let k = 1; k < points.length; k++) {
      const bx = points[k]![0]! - x0, by = points[k]![1]! - y0;
      // Points closer together than a cell add nothing the grid can see.
      if (k < points.length - 1 && (bx - ax) ** 2 + (by - ay) ** 2 < cell * cell) continue;
      stamp(ax, ay, bx, by, radius);
      ax = bx; ay = by;
    }
    if (points.length === 1) stamp(ax, ay, ax, ay, radius);
  }
  for (const { x, y, w, h, cover } of covers) {
    const i0 = Math.max(0, Math.ceil((x - x0) / cell)), i1 = Math.min(cols - 1, Math.floor((x + w - x0) / cell));
    const j0 = Math.max(0, Math.ceil((y - y0) / cell)), j1 = Math.min(rows - 1, Math.floor((y + h - y0) / cell));
    for (let j = j0; j <= j1; j++) {
      const v = ((j * cell + y0 - y) / h) * cover.h;
      for (let i = i0; i <= i1; i++) {
        if (sample(cover, ((i * cell + x0 - x) / w) * cover.w, v) >= OPAQUE) content.offer(i, j, i * cell, j * cell, cell / 2);
      }
    }
  }
  content.sweep();

  // Closing: grow by the edge and the gap, then take the gap back.
  const outside = new Field(cols, rows, cell);
  let any = false;
  for (let j = 0, at = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++, at++) {
      if (content.dist[at]! > STICKER_EDGE_WIDTH + GAP) outside.offer(i, j, i * cell, j * cell, 0); else any = true;
    }
  }
  if (!any) return null;
  outside.sweep();
  // Positive inside. Where no gap is closed the first term rules, so the edge is exactly as wide as it says.
  const inside = new Float32Array(cols * rows);
  for (let at = 0; at < inside.length; at++) {
    const v = Math.max(STICKER_EDGE_WIDTH - content.dist[at]!, outside.dist[at]! - GAP - cell / 2);
    inside[at] = v === 0 ? -0.001 : v;
  }
  fillHoles(inside, cols, rows, cell);
  return trace(inside, cols, rows, cell, x0, y0);
}

/** A sticker is cut around its outer border: what no path from outside reaches is part of it. */
function fillHoles(inside: Float32Array, cols: number, rows: number, cell: number): void {
  const open = new Uint8Array(inside.length);
  const queue: number[] = [];
  const visit = (at: number) => { if (!open[at] && inside[at]! < 0) { open[at] = 1; queue.push(at); } };
  for (let i = 0; i < cols; i++) { visit(i); visit((rows - 1) * cols + i); }
  for (let j = 0; j < rows; j++) { visit(j * cols); visit(j * cols + cols - 1); }
  while (queue.length > 0) {
    const at = queue.pop()!;
    const i = at % cols;
    if (i > 0) visit(at - 1);
    if (i < cols - 1) visit(at + 1);
    if (at >= cols) visit(at - cols);
    if (at < inside.length - cols) visit(at + cols);
  }
  for (let at = 0; at < inside.length; at++) if (!open[at] && inside[at]! < 0) inside[at] = cell;
}

/** Marching squares: per cell, which sides the border goes in and out by (0 top, 1 right, 2 bottom, 3 left), by which corners are inside. */
const CASES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [], [[3, 0]], [[0, 1]], [[3, 1]], [[1, 2]], [[3, 0], [1, 2]], [[0, 2]], [[3, 2]],
  [[2, 3]], [[2, 0]], [[0, 1], [2, 3]], [[2, 1]], [[1, 3]], [[1, 0]], [[0, 3]], [],
];

function trace(inside: Float32Array, cols: number, rows: number, cell: number, x0: number, y0: number): EdgeOutline | null {
  // A grid side is named by its first corner and direction: corner * 2 (+1 downwards).
  const next = new Map<number, number>();
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      const a = j * cols + i, b = a + 1, c = b + cols, d = a + cols;
      const code = (inside[a]! > 0 ? 1 : 0) | (inside[b]! > 0 ? 2 : 0) | (inside[c]! > 0 ? 4 : 0) | (inside[d]! > 0 ? 8 : 0);
      if (code === 0 || code === 15) continue;
      const sides = [a * 2, b * 2 + 1, d * 2, a * 2 + 1];
      let segments = CASES[code]!;
      if ((code === 5 || code === 10) && inside[a]! + inside[b]! + inside[c]! + inside[d]! > 0) segments = code === 5 ? [[3, 2], [1, 0]] : [[0, 3], [2, 1]];
      for (const [from, to] of segments) next.set(sides[from]!, sides[to]!);
    }
  }
  const point = (side: number): [number, number] => {
    const at = side >> 1, down = side & 1;
    const other = at + (down ? cols : 1);
    const t = inside[at]! / (inside[at]! - inside[other]!);
    return [x0 + ((at % cols) + (down ? 0 : t)) * cell, y0 + (Math.floor(at / cols) + (down ? t : 0)) * cell];
  };
  let d = "", minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const start of next.keys()) {
    const loop: Array<[number, number]> = [];
    for (let side: number | undefined = start; side !== undefined && next.has(side);) {
      loop.push(point(side));
      const following: number = next.get(side)!;
      next.delete(side);
      side = following;
    }
    if (loop.length < 3) continue;
    const kept = simplify(smooth(loop), 0.4);
    for (const [x, y] of kept) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
    d += `M${kept.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}Z`;
  }
  return d ? { d, minX, minY, maxX, maxY } : null;
}

/** Each point drawn towards its neighbours, twice: takes the grid's steps out of the border without moving a straight or round run. */
function smooth(points: Array<[number, number]>): Array<[number, number]> {
  let now = points;
  for (let pass = 0; pass < 2; pass++) {
    now = now.map(([x, y], i) => {
      const a = now[(i + now.length - 1) % now.length]!, b = now[(i + 1) % now.length]!;
      return [(a[0] + 2 * x + b[0]) / 4, (a[1] + 2 * y + b[1]) / 4];
    });
  }
  return now;
}

/** Leave out points within `tolerance` of the line between those kept. */
function simplify(points: Array<[number, number]>, tolerance: number): Array<[number, number]> {
  const kept: Array<[number, number]> = [points[0]!];
  let anchor = 0;
  for (let end = 2; end <= points.length; end++) {
    const a = points[anchor]!, b = points[end % points.length]!;
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
    let straight = end - anchor <= 24;
    for (let k = anchor + 1; straight && k < end; k++) straight = Math.abs((points[k]![0] - a[0]) * dy - (points[k]![1] - a[1]) * dx) / len <= tolerance;
    if (!straight) { anchor = end - 1; kept.push(points[anchor]!); }
  }
  return kept;
}

/** The edge as SVG markup under the sticker's content: a soft shadow, then white. `unit`: one page unit in the markup's own coordinates. */
export function stickerEdgeMarkup(d: string, unit: number): string {
  const n = (v: number) => (v * unit).toFixed(2);
  const rim = [10, 6, 3].map((w) => `<path d="${d}" fill="none" stroke="#000" stroke-opacity="0.045" stroke-width="${n(w)}" stroke-linejoin="round"/>`).join("");
  return `<g transform="translate(0 ${n(SHADOW_DROP)})">${rim}<path d="${d}" fill="#000" fill-opacity="0.08"/></g>`
    + `<path d="${d}" fill="#fff" stroke="#000" stroke-opacity="0.14" stroke-width="${n(1)}" stroke-linejoin="round"/>`;
}
