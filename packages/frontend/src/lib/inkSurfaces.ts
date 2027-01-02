import { queryElements } from "./documentAccess";
import type { InkInputPolicy } from "./ink";

/** The places on screen that take a pen. Each engine attached to an element is one (InkEngine addPointerHandlers), so
 *  the whiteboard, the handwriting page and the PDF page are all here and nothing else is. */
export interface InkSurface {
  element: HTMLElement;
  /** A policy of its own with this surface's settings: which pointers draw, and what a second one does. */
  policy(): InkInputPolicy;
  /** May a stroke start at this viewport point? */
  inArea(x: number, y: number): boolean;
  /** Where the drawing's origin is on screen now, and CSS px per drawing unit. */
  place(): { x: number; y: number; scale: number };
}

/** Kept on the element itself, so the page is the list: nothing to empty, and a surface taken off it is gone. */
type Marked = Element & { inkSurface?: InkSurface };
const MARK = "data-ink-surface";

export function registerInkSurface(surface: InkSurface): () => void {
  const element: Marked = surface.element;
  element.inkSurface = surface;
  element.setAttribute(MARK, "");
  return () => {
    if (element.inkSurface !== surface) return;
    delete element.inkSurface;
    element.removeAttribute(MARK);
  };
}

export const inkSurfaces = (): InkSurface[] =>
  queryElements<Marked>(`[${MARK}]`).flatMap((element) => element.inkSurface ?? []);
