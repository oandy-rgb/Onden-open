// Which sharp pictures outlive their page going out of reach (components/pdf/sharpPictures.ts).
import { describe, expect, it } from "vitest";
import { createSharpPictures } from "../components/pdf/sharpPictures";

function setup(budget: number) {
  const pictures = createSharpPictures(budget);
  const released: string[] = [];
  const wanted = new Set<string>();
  const hold = (name: string, away: number) => {
    wanted.add(name);
    return pictures.hold({ pixels: 1, wanted: () => wanted.has(name), fromCentre: () => away, release: () => released.push(name) });
  };
  return { pictures, released, wanted, hold };
}

describe("the sharp pictures kept", () => {
  it("lets go of nothing inside the budget, and of the farthest unwanted past it", () => {
    const { pictures, released, wanted, hold } = setup(2);
    hold("near", 0.2); hold("far", 0.9);
    wanted.clear(); pictures.trim();
    expect(released).toEqual([]);
    hold("new", 0);
    expect(released).toEqual(["far"]);
  });

  it("never lets go of a wanted picture, and forgets one that says it is gone", () => {
    const { released, wanted, hold } = setup(1);
    const gone = hold("a", 0.1);
    hold("b", 0.2);
    expect(released).toEqual([]);
    gone();
    wanted.clear();
    hold("c", 0);
    expect(released).toEqual(["b"]);
  });
});
