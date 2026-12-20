// The harness's one rule for what an AI is not shown (services/harness/aiWithheld.ts): a note's place leaves no tool
// result, whatever shape the tool returns attributes in; everything else is left as it was.
import { describe, expect, it } from "vitest";
import { PLACE_ATTR } from "@onden/markdown/contract";
import { isWithheldFromAi, withoutAiWithheld } from "../services/harness/aiWithheld.js";

const PLACE = JSON.stringify({ name: "台北101", lat: 25.033964, lng: 121.564472 });

describe("withoutAiWithheld", () => {
  it("drops the place from an attribute list (getNode) and keeps the other rows", () => {
    const result = { id: "n", attributes: [{ key: "_color", value: "#336699" }, { key: PLACE_ATTR, value: PLACE }, { key: "status", value: "x" }] };
    expect(withoutAiWithheld(result)).toEqual({ id: "n", attributes: [{ key: "_color", value: "#336699" }, { key: "status", value: "x" }] });
  });

  it("drops it from a record of attributes (queryView rows, frontmatter), at any depth", () => {
    const result = { rows: [{ id: "a", attributes: { status: "x", [PLACE_ATTR]: PLACE } }], nested: { frontmatter: { [PLACE_ATTR]: PLACE } } };
    expect(withoutAiWithheld(result)).toEqual({ rows: [{ id: "a", attributes: { status: "x" } }], nested: { frontmatter: {} } });
  });

  it("control: a result without a place is returned as the same object, and other keys are not withheld", () => {
    const result = { attributes: [{ key: "_color", value: "#336699" }], text: "_place is a word here" };
    expect(withoutAiWithheld(result)).toBe(result);
    expect(isWithheldFromAi("_color")).toBe(false);
    expect(isWithheldFromAi(PLACE_ATTR)).toBe(true);
    expect(withoutAiWithheld(null)).toBeNull();
    expect(withoutAiWithheld("x")).toBe("x");
  });

  it("a row named like the place but not an attribute row (no value) is left alone", () => {
    const result = [{ key: PLACE_ATTR }];
    expect(withoutAiWithheld(result)).toBe(result);
  });
});
