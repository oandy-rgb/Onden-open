import { describe, expect, it } from "vitest";
import { defaultDesign, validateDesign } from "./designV3.js";

const kept = (extra: object) => validateDesign({ ...defaultDesign(), ...extra }).design;

describe("the choices over what a site follows", () => {
  it("keeps only #rrggbb colours and known date places, item by item", () => {
    expect(kept({ slides_colors: { accent: "#2F6B4F", paper: "url(x)", font: "kai" }, list_date: "below" }))
      .toMatchObject({ slides_colors: { accent: "#2f6b4f" }, list_date: "below" });
    expect(kept({ list_date: "hidden" }).list_date).toBe("hidden");
  });

  it("stores nothing for what was never chosen, the default, or junk", () => {
    for (const extra of [{}, { slides_colors: {}, list_date: "same" }, { slides_colors: { accent: "red;}" }, list_date: "left" }]) {
      const design = kept(extra);
      expect(design).not.toHaveProperty("slides_colors");
      expect(design).not.toHaveProperty("list_date");
    }
  });
});
