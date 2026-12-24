// Whether a sticker draws inside its own box (part of the limits of a save, sticker.ts stickerWriteProblem): every line, point, box and colour is one
// a page can show there. A thick enough line or a far enough point would paint over the whole page a small sticker is placed on.

import { isSafeInkColor } from "./inkSvg.js";
import type { StickerContent } from "./sticker.js";

type Bounds = { side: number; outside: number; penSize: number; textSize: number };

export function drawnWithin({ box, ink, texts }: StickerContent, { side, outside, penSize, textSize }: Bounds): boolean {
  if (box.w > side || box.h > side) return false;
  const near = (x: number, y: number) => x >= -outside && x <= box.w + outside && y >= -outside && y <= box.h + outside;
  const line = (size: number, color: string) => size > 0 && size <= penSize && isSafeInkColor(color);
  return ink.strokes.every((s) => line(s.size, s.color) && s.points.every((p) => near(p[0], p[1])))
    && ink.shapes.every((s) => line(s.size, s.color) && near(...s.start) && near(...s.end))
    && texts.every((t) => near(t.x, t.y) && t.w <= box.w + 2 * outside && t.size <= textSize && isSafeInkColor(t.color) && !t.text.includes("\u0000"));
}
