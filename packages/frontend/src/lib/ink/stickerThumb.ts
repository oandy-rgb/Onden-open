// A sticker's thumbnail in the panel: its strokes and shapes drawn by the same renderer as a published page (@onden/markdown inkSvg), the colours
// inverted in dark mode as the ink rule says (colours are stored for a light page). A sticker with no handwriting (text boxes or pictures only) has no
// drawing here: the panel shows a plain symbol for it. Pure.

import { decodeSticker, inkToSvg } from "@onden/markdown/ink";
import { themedStrokeColor } from "./color";

/** The thumbnail as an SVG address an `<img>` can show, or null when there is nothing drawn. */
export function stickerThumbUrl(raw: unknown, dark: boolean): string | null {
  const content = decodeSticker(raw);
  if (!content || content.ink.strokes.length + content.ink.shapes.length === 0) return null;
  const svg = inkToSvg({
    version: 1, erased: {}, page: { width: Math.max(1, content.box.w) },
    strokes: content.ink.strokes.map((s) => ({ ...s, color: themedStrokeColor(s.color, dark) })),
    shapes: content.ink.shapes.map((s) => ({ ...s, color: themedStrokeColor(s.color, dark) })),
  });
  return svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : null;
}
