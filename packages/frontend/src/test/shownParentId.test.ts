// A note deleted for good on another device leaves the notes made under it naming it (the server keeps the id, migration 265): the sidebar, the
// sibling order and the moves read such a note at the top, and under its parent again once a note with that id is back (lib/utils.ts shownParentId).
import { describe, expect, it } from "vitest";
import { shownParentId } from "../lib/utils";

describe("shownParentId", () => {
  const held = new Set(["p", "q"]);
  it("a parent that is here is the parent", () => {
    expect(shownParentId({ parent_id: "p" }, held)).toBe("p");
  });
  it("no parent, or a parent that is not here (deleted for good), is the top", () => {
    expect(shownParentId({ parent_id: null }, held)).toBeNull();
    expect(shownParentId({ parent_id: "gone" }, held)).toBeNull();
  });
  it("the same id made again is the parent again", () => {
    expect(shownParentId({ parent_id: "gone" }, new Set([...held, "gone"]))).toBe("gone");
  });
});
