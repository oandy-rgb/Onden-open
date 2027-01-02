// Which block of the next text is which block of this one, told by its words (services/blockAnchors/ownWords.ts), one
// fixed case each. Pure, no database.
import { describe, expect, it } from "vitest";
import { bodyPair, retitled, sameWords, sameWordsButTime } from "../services/blockAnchors/ownWords.js";

/** The span of the line that reads `line` in `text`, without its indent. */
const spanOf = (text: string, line: string) => ({ from: text.indexOf(line), to: text.indexOf(line) + line.length });

describe("the same words", () => {
  it("is the same block without its marker, spaces and marks", () => {
    expect(sameWords("甲 乙", "- 甲乙")).toBe(true);
    expect(sameWords("甲", "- 甲 {考點}")).toBe(true);
    expect(sameWords("甲", "乙")).toBe(false);
    expect(sameWords("", "")).toBe(false);
  });

  it("needs every tag the quote has", () => {
    expect(sameWords("甲 {考點}", "甲 {單字}")).toBe(false);
    expect(sameWords("甲 {考點}", "甲")).toBe(false);
    expect(sameWords("甲", "甲 {考點}")).toBe(true);
  });

  it("reads a tag by its lower-case name", () => {
    expect(sameWords("甲 {Exam}", "甲 {exam}")).toBe(true);
    expect(sameWords("甲 {ß}", "甲 {ss}")).toBe(false);
  });

  it("counts a function the same however it is written", () => {
    expect(sameWords("甲 {任務}", "甲 {{task}}")).toBe(true);
    expect(sameWords("甲 {{task}}", "甲 {{review}}")).toBe(false);
  });

  it("needs a box where a tagged quote had one", () => {
    expect(sameWords("- [ ] 甲 {{task}}", "甲 {{task}}")).toBe(false);
    expect(sameWords("- [ ] 甲", "甲")).toBe(true); // an untagged box makes nothing that would be lost
  });

  it("at one place, leaves out the time a task line starts with", () => {
    expect(sameWordsButTime("- [ ] 15:00–16:00 甲", "- [ ] 甲 {{task}}")).toBe(true);
    expect(sameWordsButTime("- [ ] 甲 {{task}}", "- [x] 9:00 甲 {{task}}")).toBe(true);
    expect(sameWordsButTime("- [ ] 15:00 甲", "- [ ] 15:00 乙")).toBe(false);
    expect(sameWordsButTime("- [ ] 15:00", "- [ ] 16:00")).toBe(false); // no words of its own
    expect(sameWordsButTime("- [ ] 15:00 甲 {{task}}", "- [ ] 甲")).toBe(false); // the tag is gone
    expect(sameWords("- [ ] 15:00 甲", "- [ ] 16:00 甲")).toBe(false); // elsewhere the time tells two lines apart
  });
});

describe("a task line with other words", () => {
  const line = "- [ ] 甲 {{task}} {考點}";
  it("is still the line while its box and every tag are there", () => {
    expect(retitled(line, "- [x] 完全不同的字 {考點} {{task}}")).toBe(true);
    expect(retitled(line, "- [ ] 乙 {{task}}")).toBe(false);
    expect(retitled(line, "乙 {{task}} {考點}")).toBe(false);
  });
  it("is one line, and was a task before", () => {
    expect(retitled(line, `${line}\n多一行 {{task}} {考點}`)).toBe(false);
    expect(retitled("- [ ] 甲", "- [ ] 乙 {{task}}")).toBe(false);
    expect(retitled("甲 {{task}}", "- [ ] 乙 {{task}}")).toBe(false);
  });
});

describe("where a block that was not left where the positions led stands now", () => {
  const stood = (text: string, line: string) => spanOf(text, line);

  it("is the quoted line, once before and once after, though another line says the same words", () => {
    const before = "甲 {考點}\n乙", after = "乙\n甲 {考點}\n- 甲 {考點}";
    expect(bodyPair(before, after).sameBlock("甲 {考點}", stood(before, "甲 {考點}"), "乙")).toEqual(spanOf(after, "甲 {考點}"));
  });

  it("is told by its words when its marks were rewritten", () => {
    const before = "甲 {task}\n乙", after = "乙\n甲 {{task}}";
    expect(bodyPair(before, after).sameBlock("甲 {task}", stood(before, "甲 {task}"), "乙")).toEqual(spanOf(after, "甲 {{task}}"));
  });

  it("stays when the positions led to the quote or to its words", () => {
    const stoodAt = { from: 0, to: 6 };
    expect(bodyPair("甲 {考點}", "甲 {考點}").sameBlock("甲 {考點}", stoodAt, "甲 {考點}")).toBeNull();
    const pair = bodyPair("甲 {考點}", "- 甲 {考點}");
    expect(pair.sameBlock("甲 {考點}", stoodAt, "- 甲 {考點}")).toBeNull();
    expect(pair.sameBlock("甲 {考點}", stoodAt, null)).toEqual({ from: 0, to: 8 });
  });

  it("is nothing where the words stood elsewhere before, stand twice, or are taken", () => {
    const before = "甲 {考點}\n乙", after = "乙\n甲 {考點}";
    expect(bodyPair(before, after).sameBlock("甲 {考點}", { from: 7, to: 8 }, "乙")).toBeNull();
    expect(bodyPair(before, "甲 {考點}\n甲 {考點}").sameBlock("甲 {考點}", stood(before, "甲 {考點}"), "乙")).toBeNull();
    expect(bodyPair(before, after).sameBlock("甲 {考點}", stood(before, "甲 {考點}"), "乙", [spanOf(after, "甲 {考點}")])).toBeNull();
  });

  it("is not a line that lost the quote's tag, even where another line has it", () => {
    const before = "甲 {考點}\n乙", after = "乙 {考點}\n甲";
    expect(bodyPair(before, after).sameBlock("甲 {考點}", stood(before, "甲 {考點}"), "乙")).toBeNull();
  });

  it("is taken only by an anchor that overlaps it, not one that ends or starts where it does", () => {
    const before = "甲 {考點}\n乙", after = "乙\n甲 {考點}\n丙";
    const found = spanOf(after, "甲 {考點}");
    const touching = [{ from: 0, to: found.from }, { from: found.to, to: found.to + 2 }];
    expect(bodyPair(before, after).sameBlock("甲 {考點}", stood(before, "甲 {考點}"), "乙", [{ from: found.from + 1, to: found.to + 1 }])).toBeNull();
    expect(bodyPair(before, after).sameBlock("甲 {考點}", stood(before, "甲 {考點}"), "乙", touching)).toEqual(found);
  });
});

describe("a task line moved and edited in one write", () => {
  const quote = "- [ ] 買牛奶和麵包 {{task}}";
  const edited = (after: string, q = quote, claimed: { from: number; to: number }[] = []) =>
    bodyPair(`${q}\n\n其他`, after).editedTaskLine(q, claimed);

  it("is the one new task line that holds its words with words added", () => {
    const line = "- [ ] 買牛奶和麵包跟蛋 {{task}}";
    const after = `其他\n\n  ${line}`;
    expect(edited(after)).toEqual(spanOf(after, line));
  });

  it("or with words left out", () => {
    const line = "- [ ] 買牛奶麵包 {{task}}";
    expect(edited(`其他\n\n${line}`)).toEqual(spanOf(`其他\n\n${line}`, line));
  });

  it("is not a line whose words were replaced", () => {
    expect(edited("其他\n\n- [ ] 買牛奶和餅乾 {{task}}")).toBeNull();
  });

  it("is not a line that only keeps a small part of it", () => {
    expect(edited("其他\n\n- [ ] 買 {{task}}")).toBeNull();
  });

  it("is nothing while a line still says the old words", () => {
    expect(edited(`- [ ] 買牛奶和麵包 {{task}}\n- [ ] 買牛奶和麵包跟蛋 {{task}}`)).toBeNull();
  });

  it("is not a task line that was there before", () => {
    const other = "- [ ] 買牛奶和麵包跟蛋 {{task}}";
    expect(bodyPair(`${quote}\n${other}`, other).editedTaskLine(quote, [])).toBeNull();
  });

  it("is nothing when two new lines could be it, or two say the same", () => {
    expect(edited("- [ ] 買牛奶和麵包跟蛋 {{task}}\n- [ ] 買牛奶和麵包跟米 {{task}}")).toBeNull();
    expect(edited("- [ ] 買牛奶和麵包跟蛋 {{task}}\n- [ ] 買牛奶和麵包跟蛋 {{task}}")).toBeNull();
  });

  it("is not a line another anchor stands on", () => {
    const line = "- [ ] 買牛奶和麵包跟蛋 {{task}}";
    expect(edited(line, quote, [spanOf(line, line)])).toBeNull();
    expect(edited(line, quote, [{ from: 1, to: line.length + 1 }])).toBeNull();
    const after = `其他\n\n${line}\n\n尾`;
    const found = spanOf(after, line);
    expect(edited(after, quote, [{ from: 0, to: found.from }, { from: found.to, to: after.length }])).toEqual(found);
  });

  it("is only looked for from one tagged task line", () => {
    const after = "- [ ] 買牛奶和麵包跟蛋 {{task}}";
    expect(edited(after, "- [ ] 買牛奶和麵包")).toBeNull();
    expect(edited(after, "買牛奶和麵包 {{task}}")).toBeNull();
    // two lines of quote that together are a part of the new line: only their being two lines refuses them
    expect(edited("- [ ] 買牛奶和麵包跟蛋 {{task}}", "- [ ] 買牛奶和麵包\n跟蛋 {{task}}")).toBeNull();
  });
});
