// Scrolling a page book asks the view only where it is, not how tall it is: that was read when it last changed size
// (lib/ink/pageDrawPlanStore.ts). Asking on each scroll lays the page out again.
import { describe, expect, it } from "vitest";
import { DrawPlanStore } from "../lib/ink";

describe("the draw plan store", () => {
  it("does not read the scroller's height while it scrolls", () => {
    let top = 0, heightReads = 0;
    const scroller = {
      get scrollTop() { return top; },
      get clientHeight() { heightReads++; return 500; },
      addEventListener(_type: string, listener: () => void) { this.scroll = listener; },
      removeEventListener() {},
      scroll: () => {},
    };
    const plan = new DrawPlanStore();
    plan.setPages([0, 1, 2, 3].map((i) => ({ key: String(i), top: i * 1000, height: 900, width: 600 })));
    const stop = plan.attach(scroller as unknown as HTMLElement);
    expect(plan.tierOf("0")).toBe("onScreen");
    const before = heightReads;
    top = 2000;
    scroller.scroll();
    expect(plan.tierOf("2")).toBe("onScreen");
    expect(heightReads).toBe(before);
    stop();
  });
});
