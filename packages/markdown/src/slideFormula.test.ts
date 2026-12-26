// A formula written on one line goes where a fenced one goes.
import { describe, expect, it } from "vitest";
import { pagesOf } from "./slidePages.js";

const page = (md: string) => pagesOf(md)[0]!;

describe("a formula on a line of its own", () => {
  it("is on the slide, like a fenced one, not in the speaker notes", () => {
    const p = page("## T\n\n- a\n\n$$E = mc^2$$");
    expect(p.parts.body.map((b) => b.kind)).toEqual(["list", "math"]);
    expect(p.notes).toBe("");
  });
  it("a sentence with a formula in it stays a paragraph", () => {
    expect(page("## T\n\n- a\n\nwe know $$x$$ and $$y$$").notes).toContain("we know");
    expect(page("## T\n\n- a\n\n$$x$$ and $$y$$").notes).toContain("and");
  });
});

describe("the line that used to be a subtitle", () => {
  it("goes to the speaker notes when a formula shares the page", () => {
    const p = page("# T\n\nA line under it.\n\n$$x$$");
    expect(p.parts.subtitle).toBeNull();
    expect(p.notes).toBe("A line under it.");
    expect(p.autoLayout).toBe("codeMath");
  });
});
