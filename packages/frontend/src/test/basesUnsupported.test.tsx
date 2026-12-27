// An onden-base condition Onden can't run is named where the block is drawn, never skipped without a word.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { baseQuery } from "@onden/markdown/base-query";
import { parseBaseSpec } from "@onden/markdown";
import BaseRenderer from "../components/views/BaseRenderer";

afterEach(cleanup);

const VIEWS = "views:\n  - type: list\n";
const named = (filters: string): string[] => {
  render(<BaseRenderer source={filters + VIEWS} nodes={[]} />);
  return screen.queryAllByText(/Not supported/).map((el) => el.textContent!.split(": ").slice(1).join(": "));
};

describe("an onden-base condition that can't be run", () => {
  it.each([
    ["a function", `filters:\n  and:\n    - file.inFolder("work")\n`, ['file.inFolder("work")']],
    ["an expression", `filters: status == "a" || status == "b"\n`, ['status == "a" || status == "b"']],
    ["inside not", `filters:\n  not:\n    - nonsense(1)\n`, ["nonsense(1)"]],
    ["a date that is none", `filters: file.eventsSince("soon")\n`, ['file.eventsSince("soon")']],
    ["an unknown operator", `filters:\n  xor:\n    - a == 1\n`, ["xor:"]],
    ["a line that is no list item", `filters:\n  file.hasTag("x")\n`, ['file.hasTag("x")']],
    ["a list item without its dash", `filters:\n  and:\n    - file.hasTag("x")\n    bogus(1)\n    - nonsense(2)\n`, ["nonsense(2)", "bogus(1)"]],
    ["a line indented too far", `filters:\n  and:\n    - a == 1\n      - file.hasTag("x")\n    - nonsense(2)\n`, ["nonsense(2)", '- file.hasTag("x")']],
    ["a list under a line without its dash", `filters:\n  status == "a"\n  - nonsense(2)\n`, ['status == "a"', "- nonsense(2)"]],
    ["a comparison that reads as a key", `filters:\n  - time == 10:\n`, ["time == 10"]],
    ["two operators in one map", `filters:\n  and:\n    - a == 1\n  or:\n    - b == 2\n`, ["and:", "or:"]],
    ["a key written twice", `filters:\n  and:\n    - a == 1\n  and:\n    - b == 2\n`, ["and:", "- b == 2"]],
    ["an operator without a list", `filters:\n  not: a == 1\n`, ["not: a == 1"]],
  ])("names %s", (_what, filters, expected) => expect(named(filters)).toEqual(expected));

  it("still reads the views after a line that fits nowhere", () => {
    const spec = parseBaseSpec(`filters: a == 1\n  stray\n${VIEWS}`);
    expect(spec.views).toHaveLength(1);
    expect(JSON.stringify(baseQuery(spec, spec.views[0]!, { limit: 1, offset: 0 }).match)).toContain('"always":false');
  });

  it("names a view's own condition", () => {
    render(<BaseRenderer source={"views:\n  - type: list\n    filters: oops\n"} nodes={[]} />);
    expect(screen.getByText(/Not supported/).textContent).toContain("oops");
  });

  it.each([
    ["a quoted value holding a colon", `filters:\n  and:\n    - status == "a: b"\n`],
    ["an unquoted line holding a quoted colon", `filters:\n  and:\n    - url == "http://x"\n`],
    ["a list level with its key", `filters:\n  and:\n  - status == "a"\n`],
    ["nothing written", `filters:\n`],
    ["a block of text under another section", `formulas:\n  total: |\n    price * 2\n`],
  ])("says nothing about %s", (_what, filters) => expect(named(filters)).toEqual([]));

  it("keeps those conditions in the query instead of dropping them", () => {
    for (const filters of [`filters:\n  and:\n    - status == "a: b"\n`, `filters:\n  and:\n  - status == "a"\n`]) {
      const spec = parseBaseSpec(filters + VIEWS);
      expect(JSON.stringify(baseQuery(spec, spec.views[0]!, { limit: 1, offset: 0 }).match)).toContain('"property":"status"');
    }
  });
});
