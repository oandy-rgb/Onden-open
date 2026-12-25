import { describe, expect, it } from "vitest";
import { handedAt, handOf, inSaveOrder, saveStampOf, type SaveRecord } from "../lib/saveOrder";

describe("the order saves were handed over in", () => {
  it("stamps a save once, later saves later", () => {
    const first = handedAt("first");
    const second = handedAt("second");
    expect(second).toBeGreaterThan(first);
    expect(handedAt("first")).toBe(first);
    expect(saveStampOf("never")).toBeUndefined();
    expect(handedAt(null)).toBeGreaterThan(second);
  });

  // Records kept by an older build carry no stamp: they are all still there, first, in the order they were given.
  it("reads records without a stamp, ahead of stamped ones and in their own order", () => {
    const records = [{ id: "new", handed_at: handedAt(null) }, { id: "old one" }, { id: "old two", handed_at: null }];
    expect(inSaveOrder(records).map((record) => record.id)).toEqual(["old one", "old two", "new"]);
  });

  // A row's place in the queue (`made_at`) can be later than its hand-over (written late), also in a row an older build
  // left: it is never read as the hand-over.
  it("goes by the hand-over only, never by the place in the queue", () => {
    type Row = SaveRecord & { made_at: number };
    const late: Row = { handed_at: 1, made_at: 9 }, older: Row = { made_at: 5 };
    expect(handOf(late)).toBe(1);
    expect(handOf(older)).toBeUndefined();
    expect(inSaveOrder([late, older])).toEqual([older, late]);
  });
});
