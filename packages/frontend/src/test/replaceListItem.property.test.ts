// A multi-value field edited while another device adds and removes entries: the typed text is always there, and no
// entry of the other person's is lost or overwritten.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { replaceListItem } from "../components/attributes/replaceListItem";

const word = fc.constantFrom("ann", "bob", "cat", "dan", "eve");
const count = (list: readonly string[], item: string) => list.filter((it) => it === item).length;

describe("replaceListItem", () => {
  it("keeps the typed text and every other entry, whatever happened to the list meanwhile", () => {
    fc.assert(fc.property(fc.array(word, { maxLength: 8 }), fc.nat(8), word, fc.string({ minLength: 1, maxLength: 4 }),
      (latest, at, was, typed) => {
        const next = replaceListItem(latest, at, was, typed);
        expect(next).toContain(typed);
        // The list as it is now, less at most the one entry that was being edited, plus the typed text.
        const rest = [...next];
        rest.splice(rest.indexOf(typed), 1);
        const expected = [...latest];
        if (expected.includes(was)) expected.splice(expected.indexOf(was), 1);
        expect([...rest].sort()).toEqual(expected.sort());
        expect(count(rest, was)).toBe(Math.max(0, count(latest, was) - 1));
      }));
  });

  it("finds the entry by its text after entries above it were removed or added", () => {
    expect(replaceListItem(["bob", "cat"], 2, "cat", "cat-mine")).toEqual(["bob", "cat-mine"]);
    expect(replaceListItem(["new", "ann", "bob", "cat"], 1, "bob", "bob-mine")).toEqual(["new", "ann", "bob-mine", "cat"]);
    expect(replaceListItem(["ann", "bob"], 2, "cat", "cat-mine")).toEqual(["ann", "bob", "cat-mine"]);
    expect(replaceListItem(["x", "a", "x"], 2, "x", "y")).toEqual(["x", "a", "y"]);
    expect(replaceListItem(["ann"], 1, "bob", "")).toEqual(["ann"]);
  });
});
