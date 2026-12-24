// The selected things following a drag, before anything is changed. The ink is drawn once onto a canvas of
// its own (and left out of the page meanwhile); text boxes and pictures are the page's own elements, shifted
// with a CSS transform. A pointer event only writes transforms: nothing of the page is redrawn or re-rendered.

import { cappedPixelRatio } from "./pageZoom";
import { pixelRatio } from "./pageSurfaceEnv";
import { paintStroke } from "./renderer";
import { shapeStrokes } from "./shapes";
import { frameScale, type FrameMap } from "./frameTransform";
import type { InkClip } from "./clip";
import type { InkRect, InkSelection } from "./select";
import type { PageSelection } from "./pageSelection";

export type SelectionGhost = {
  /** Show the things where the frame `map.to` would put them. */
  follow(map: FrameMap): void;
  /** Put the page back as it is. */
  drop(): void;
};

/** `engine` draws the page: it gives the ink's copy and leaves it out while the ghost is up. */
export function liftSelection({ sheet, selection, box, pageWidth, engine }: {
  /** The page's element (the ghost goes in it, the boxes and pictures are found in it). */
  sheet: HTMLElement;
  selection: PageSelection;
  /** The frame as it is now (page units). */
  box: InkRect;
  pageWidth: number;
  engine: { copyItems(s: InkSelection): InkClip; setHidden(s: InkSelection | null): void } | null;
}): SelectionGhost {
  const scale = sheet.clientWidth / pageWidth || 1;
  const clip = engine && selection.strokeIds.length + selection.shapeIds.length > 0 ? engine.copyItems(selection) : null;
  let canvas: HTMLCanvasElement | null = null;
  if (clip) {
    canvas = sheet.ownerDocument.createElement("canvas");
    canvas.className = "ink-selection-ghost";
    const width = (box.x2 - box.x1) * scale, height = (box.y2 - box.y1) * scale;
    const ratio = cappedPixelRatio(width, height, pixelRatio());
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    Object.assign(canvas.style, { left: `${box.x1 * scale}px`, top: `${box.y1 * scale}px`, width: `${width}px`, height: `${height}px` });
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.setTransform(scale * ratio, 0, 0, scale * ratio, -box.x1 * scale * ratio, -box.y1 * scale * ratio);
      // Finished strokes, as the page draws them; paper is white in both themes, so never themed for dark.
      for (const stroke of [...clip.strokes, ...clip.shapes.flatMap(shapeStrokes)]) paintStroke(ctx, stroke, undefined, { dark: false });
    }
    sheet.appendChild(canvas);
    engine!.setHidden(selection);
  }
  const ids = [
    ...selection.textIds.map((id) => `[data-page-text-box="${CSS.escape(id)}"]`),
    ...selection.imageIds.map((id) => `[data-page-image="${CSS.escape(id)}"]`),
  ];
  const elements = ids.length ? [...sheet.querySelectorAll<HTMLElement>(ids.join(","))] : [];
  // Where each element sits in the page (CSS px), read once before any transform.
  const origin = sheet.getBoundingClientRect();
  const placed = elements.map((element) => {
    const rect = element.getBoundingClientRect();
    return { element, x: rect.left - origin.left, y: rect.top - origin.top };
  });
  const at = (element: HTMLElement, x: number, y: number, map: FrameMap) => {
    const k = frameScale(map);
    const dx = (map.to.x1 - map.from.x1 * k) * scale + x * (k - 1);
    const dy = (map.to.y1 - map.from.y1 * k) * scale + y * (k - 1);
    element.style.transformOrigin = "0 0";
    element.style.transform = `translate(${dx}px, ${dy}px) scale(${k})`;
  };
  return {
    follow(map) {
      if (canvas) at(canvas, box.x1 * scale, box.y1 * scale, map);
      for (const item of placed) at(item.element, item.x, item.y, map);
    },
    drop() {
      canvas?.remove();
      if (clip) engine!.setHidden(null);
      for (const { element } of placed) { element.style.transform = ""; element.style.transformOrigin = ""; }
    },
  };
}
