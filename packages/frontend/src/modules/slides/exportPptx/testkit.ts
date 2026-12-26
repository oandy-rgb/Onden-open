import { vi } from "vitest";

/** jsdom lays nothing out: gives every element a place, in drawing order (the canvas the full 1920 × 1080). For tests of reading a slide. */
export function placeElements(): void {
  let n = 0;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const full = this.classList.contains("sv-canvas");
    const y = full ? 0 : 60 * (1 + (n++ % 16)); // every place is on the canvas
    return { x: full ? 0 : 100, y, left: full ? 0 : 100, top: y, width: full ? 1920 : 800, height: full ? 1080 : 50, right: 900, bottom: y + 50, toJSON() {} } as DOMRect;
  });
}

/** happy-dom lays nothing out: a test says where each element's box is. */
export function placeBoxes(at: (el: Element) => { top: number; bottom: number }): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const { top, bottom } = at(this);
    return { top, bottom, left: 0, right: 100, x: 0, y: top, width: 100, height: bottom - top, toJSON: () => ({}) } as DOMRect;
  });
}
