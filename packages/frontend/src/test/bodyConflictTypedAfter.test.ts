// A conflict waits in the inbox, the person goes on typing on the kept line, then presses a button.
import { describe, it, expect } from "vitest";
import { resolveBodyConflict, type BodyConflictRegion } from "../lib/bodyConflict";
import { PROPS_SEED } from "./helpers/propsConfig";

const region = (kept: string, leftOut: string, before: string, after: string): BodyConflictRegion =>
  ({ base: "舊\n", incoming: kept, current: leftOut, before, after });

const LINES = [
  { name: "a paragraph", kept: "買豆漿", leftOut: "買咖啡" },
  { name: "a list item", kept: "- 買豆漿", leftOut: "- 買咖啡" },
  { name: "a quote", kept: "> 買豆漿", leftOut: "> 買咖啡" },
  { name: "a table row", kept: "| 豆漿 | 2 |", leftOut: "| 咖啡 | 1 |" },
];

describe.each(LINES)("typing after a conflict on $name", ({ kept, leftOut }) => {
  // the kept line in the middle of the note, and as the last line of a note with no final newline
  const middle = region(`${kept}\n`, `${leftOut}\n`, "清單\n", "結束\n");
  const last = region(kept, leftOut, "清單\n", "");

  it("keep both puts the left-out line after the whole line", () => {
    expect(resolveBodyConflict(`清單\n${kept} and more\n結束\n`, middle, "both"))
      .toBe(`清單\n${kept} and more\n${leftOut}\n結束\n`);
    expect(resolveBodyConflict(`清單\n${kept} and more`, last, "both"))
      .toBe(`清單\n${kept} and more\n${leftOut}`);
  });

  it("use the left-out text asks for a hand edit instead of rewriting the edited line", () => {
    expect(resolveBodyConflict(`清單\n${kept} and more\n結束\n`, middle, "other")).toBeNull();
    expect(resolveBodyConflict(`清單\n${kept} and more`, last, "other")).toBeNull();
    expect(resolveBodyConflict(`清單\n先說一句 ${kept}`, last, "other")).toBeNull();
  });
});

const plain = region("買豆漿\n", "買咖啡\n", "清單\n", "結束\n");

it("takes the typed-on line between its neighbours, not another copy of the words", () => {
  expect(resolveBodyConflict("清單\n買豆漿 and more\n結束\nx\n買豆漿\n", plain, "both"))
    .toBe("清單\n買豆漿 and more\n買咖啡\n結束\nx\n買豆漿\n");
  expect(resolveBodyConflict("清單\n買豆漿 and more\n結束\nx\n買豆漿\n", plain, "other")).toBeNull();
});

it("does not take the same words on an unrelated line", () => {
  for (const body of ["清單\n買燕麥\n結束\n不要買豆漿了\n", "清單\n結束\n- 買豆漿機\n", "清單\n買黑豆漿\n結束\n買豆漿機\n"]) {
    expect(resolveBodyConflict(body, plain, "both"), body).toBeNull();
    expect(resolveBodyConflict(body, plain, "other"), body).toBeNull();
  }
});

it("between blank lines: takes the typed-on paragraph, not a longer one that holds the words", () => {
  const r = region("買豆漿\n", "買咖啡\n", "\n", "\n");
  expect(resolveBodyConflict("清單\n\n買豆漿 and more\n\n尾\n", r, "both")).toBe("清單\n\n買豆漿 and more\n買咖啡\n\n尾\n");
  expect(resolveBodyConflict("清單\n\n不要買豆漿了\n\n尾\n", r, "both")).toBeNull();
  expect(resolveBodyConflict("清單\n\n買豆漿機\n尾\n", r, "both")).toBeNull();
});

it("an untouched kept line is still found when a longer line elsewhere holds its words", () => {
  const body = "清單!\n買豆漿\n結束\n買豆漿機\n";
  expect(resolveBodyConflict(body, plain, "both")).toBe("清單!\n買豆漿\n買咖啡\n結束\n買豆漿機\n");
  expect(resolveBodyConflict(body, plain, "other")).toBe("清單!\n買咖啡\n結束\n買豆漿機\n");
});

it("random typing at either end of the kept line: every word once, typed words stay on their line", () => {
  let seed = (Math.abs(PROPS_SEED) % 2147483646) + 1;
  const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const word = () => Array.from({ length: 1 + pick(6) }, () => "abc 字。|>-"[pick(11)]).join("");
  for (let round = 0; round < 2000; round++) {
    const { kept, leftOut } = LINES[pick(LINES.length)]!;
    const isLast = pick(2) === 0;
    const end = isLast && pick(2) === 0 ? "" : "\n";
    const r = region(kept + end, leftOut + end, "頭\n", isLast ? "" : "尾\n");
    const head = pick(3) === 0 ? word() : "";
    const tail = head === "" ? word() : "";
    const line = head + kept + tail;
    // sometimes the same words stand on a longer line further down
    const far = !isLast && pick(2) === 0 ? `x\n${kept}${word()}\n` : "";
    const rest = isLast ? end : `\n尾\n${far}`;
    const out = resolveBodyConflict(`頭\n${line}${rest}`, r, "both");
    expect(out?.replace(/\n$/, ""), `PROPS_SEED=${PROPS_SEED} round ${round}: ${JSON.stringify({ line, r })}`)
      .toBe(`頭\n${line}\n${leftOut}${isLast ? "" : `\n尾\n${far}`.replace(/\n$/, "")}`);
  }
});
