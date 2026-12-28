import { describe, expect, it } from "vitest";
import { anchorAtViewTop, scrollToAnchor } from "./viewAnchor";

const GUTTER = 12;
const RATIO = 1.4;
/** The first sheet of a book whose pages are `width` wide, in a view at `viewTop` scrolled by `scrollTop`. */
const sheet = (width: number, viewTop: number, scrollTop: number) => ({ top: viewTop + GUTTER - scrollTop, width, height: width * RATIO });

/** The scroll position after the pages go from `from` wide to `to` wide, never below the top. */
const resize = (scrollTop: number, from: number, to: number, viewTop = 100) => {
  const anchor = anchorAtViewTop("p", sheet(from, viewTop, scrollTop), viewTop);
  return Math.max(0, scrollTop + scrollToAnchor(anchor, sheet(to, viewTop, scrollTop), viewTop));
};

describe("the point at the top of the view across a change of page width", () => {
  it("keeps a view resting at the top there, widened and narrowed back", () => {
    for (let from = 320; from <= 1400; from += 135) {
      for (let to = 320; to <= 1900; to += 155) {
        const wide = resize(0, from, to);
        expect(wide).toBeCloseTo(0);
        expect(resize(wide, to, from)).toBeCloseTo(0);
      }
    }
  });

  it("keeps the same place on the page at the top of the view", () => {
    // half way down the first sheet, then twice as wide: still half way down
    expect(resize(GUTTER + (600 * RATIO) / 2, 600, 1200)).toBeCloseTo(GUTTER + (1200 * RATIO) / 2);
  });
});
