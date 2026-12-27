import { vi } from "vitest";

/** Every ink page counts as on the screen at once, as it does in a browser whose
 *  IntersectionObserver has reported (the page book only builds an engine for a page near the
 *  screen, and this test environment's IntersectionObserver never reports). Call in `beforeEach`;
 *  undo with `vi.unstubAllGlobals()`. */
export function stubPagesNearScreen(): void {
  watched.clear();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly onChange: (entries: Array<{ isIntersecting: boolean; target: Element }>) => void) {}
    observe(target: Element) { watched.set(target, this.onChange); this.onChange([{ isIntersecting: true, target }]); }
    disconnect() {}
    unobserve(target: Element) { watched.delete(target); }
  });
}

const watched = new Map<Element, (entries: Array<{ isIntersecting: boolean; target: Element }>) => void>();

/** What `element` watches scrolls away (false) or back (true); wrap in `act`. */
export function scrollNear(element: Element, near: boolean): void {
  for (const [target, onChange] of watched) if (element === target || element.contains(target) || target.contains(element)) onChange([{ isIntersecting: near, target }]);
}
