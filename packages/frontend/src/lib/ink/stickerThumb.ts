// A sticker's thumbnail in the panel and the import preview: its strokes, shapes and text boxes drawn by the same renderer as an exported page
// (@onden/markdown inkOverlayToSvg), the colours inverted in dark mode as the ink rule says (colours are stored for a light page). A sticker of
// pictures only has no drawing here: the panel shows a plain symbol for it. Pure.

import { decodeSticker, inkOverlayToSvg } from "@onden/markdown/ink";
import { themedStrokeColor } from "./color";

/** Room around the sticker's box for the half of a pen line that reaches past its points. */
const PAD = 8;

/** The thumbnail as an SVG address an `<img>` can show, or null when there is nothing drawn. */
export function stickerThumbUrl(raw: unknown, dark: boolean): string | null {
  const content = decodeSticker(raw);
  if (!content) return null;
  const themed = <T extends { color: string }>(item: T): T => ({ ...item, color: themedStrokeColor(item.color, dark) });
  const size = { width: Math.max(1, content.box.w), height: Math.max(1, content.box.h) };
  const svg = inkOverlayToSvg(
    { size, doc: { version: 1, erased: {}, page: { width: size.width }, strokes: content.ink.strokes.map(themed), shapes: content.ink.shapes.map(themed) } },
    content.texts.map(themed),
  );
  if (!svg) return null;
  const framed = svg.replace(/width="[^"]*" height="[^"]*" viewBox="[^"]*"/, `width="${size.width + 2 * PAD}" height="${size.height + 2 * PAD}" viewBox="${-PAD} ${-PAD} ${size.width + 2 * PAD} ${size.height + 2 * PAD}"`);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(framed)}`;
}
