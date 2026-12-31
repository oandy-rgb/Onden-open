// A stored view's layout may be the whiteboard's, a note view's, or a retired one (kept and accepted, never drawn;
// services/viewLayouts.ts). No database.
import { beforeAll, describe, expect, it } from "vitest";
import { assertLayoutForTag, viewCreateSchema, viewPatchSchema } from "../services/tagViews.js";
import { CONTENT_LAYOUT, retiredViewLayouts } from "@onden/markdown/contract";
import { isNoteOnlyViewLayout, isStoredViewLayout, WHITEBOARD_LAYOUT } from "../services/viewLayouts.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

beforeAll(() => registerShippedModules());

describe("stored view layouts", () => {
  it("accept what an older app or a backup still sends: the retired layouts, on a tag and on a note", () => {
    expect(retiredViewLayouts()).toEqual(["table", "kanban", "calendar", "gallery"]);
    for (const layout of retiredViewLayouts()) {
      expect(viewCreateSchema.parse({ name: "x", layout }).layout).toBe(layout);
      expect(isNoteOnlyViewLayout(layout)).toBe(false);
    }
    expect(isStoredViewLayout(WHITEBOARD_LAYOUT)).toBe(true);
  });

  it("a canvas view can be created and patched with its place and hidden flag", () => {
    expect(viewCreateSchema.parse({ name: "Canvas", layout: "canvas", pin_order: 2 })).toMatchObject({ layout: "canvas", pin_order: 2, visible_fields: [] });
    expect(viewPatchSchema.parse({ layout_config: { hidden: true } })).toEqual({ layout_config: { hidden: true } });
    expect(viewPatchSchema.parse({ pin_order: 0 })).toEqual({ pin_order: 0 });
  });

  it("the slides' 「簡報」 is a stored layout of a note's views, not a retired one", () => {
    expect(isStoredViewLayout("slides")).toBe(true);
    expect(retiredViewLayouts()).not.toContain("slides");
    expect(viewCreateSchema.parse({ name: "Slides", layout: "slides" })).toMatchObject({ layout: "slides", visible_fields: [] });
  });

  it("only a note's tab row takes the slides view: a tag's views refuse it, with every other layout allowed", () => {
    expect(isNoteOnlyViewLayout("slides")).toBe(true);
    for (const layout of [...retiredViewLayouts(), WHITEBOARD_LAYOUT, undefined]) expect(isNoteOnlyViewLayout(layout)).toBe(false);
    expect(() => assertLayoutForTag("slides")).toThrowError(expect.objectContaining({ status: 422, code: "view_layout_not_for_tags" }));
    expect(() => assertLayoutForTag("canvas")).not.toThrow();
    expect(() => assertLayoutForTag(undefined)).not.toThrow();
  });

  it("a note's own 「內容」 tab is a stored layout of a note's views: and a tag's views refuse it", () => {
    expect(CONTENT_LAYOUT).toBe("content");
    expect(isStoredViewLayout(CONTENT_LAYOUT)).toBe(true);
    expect(isNoteOnlyViewLayout(CONTENT_LAYOUT)).toBe(true);
    expect(viewCreateSchema.parse({ name: "Content", layout: "content", pin_order: 3 })).toMatchObject({ layout: "content", pin_order: 3, visible_fields: [] });
    expect(() => assertLayoutForTag(CONTENT_LAYOUT)).toThrowError(expect.objectContaining({ status: 422, code: "view_layout_not_for_tags" }));
  });

  it("an unknown layout is still refused, and the old list layout is a table", () => {
    expect(viewCreateSchema.safeParse({ name: "x", layout: "timeline" }).success).toBe(false);
    expect(viewCreateSchema.parse({ name: "x", layout: "list" }).layout).toBe("table");
  });
});
