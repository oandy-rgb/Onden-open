import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { embedEditable } from "./embedExtract.js";

const NOTE = "## Goals\n\ntext\n\n## Next\n\nlater\n";
const piece = fc.stringMatching(/^[a-z]{1,8}( [a-z]{1,8}){0,3}$/);

describe("writing an embed's part back", () => {
  it("a heading's anchor: an edit keeps the gap and the next section", () => {
    const part = embedEditable(NOTE, { blockId: "h" }, [{ id: "h", from: 0, to: 8 }])!;
    expect(part.apply("## Goals\n\nnew").markdown).toBe("## Goals\n\nnew\n\n## Next\n\nlater\n");
  });

  it("an empty section is found at its own place, not inside a longer heading", () => {
    const note = "## 目標設定\n\nA\n\n## 目標\n";
    expect(embedEditable(note, { heading: "目標" })!.apply("## 目標\n\nB").markdown).toBe("## 目標設定\n\nA\n\n## 目標\n\nB\n");
  });

  it("a second edit replaces what the first wrote, with its heading renamed", () => {
    const once = embedEditable(NOTE, { heading: "Goals" })!.apply("## Aims\n\ntext");
    expect(once.apply("## Aims\n\nmore").markdown).toBe("## Aims\n\nmore\n\n## Next\n\nlater\n");
  });

  it("finds its part in a changed note only where it cannot be mistaken", () => {
    const part = embedEditable(NOTE, { heading: "Goals" })!;
    expect(part.foundIn(`new\n\n${NOTE}`)!.apply("## Goals\n\nx").markdown).toBe(`new\n\n## Goals\n\nx\n\n## Next\n\nlater\n`);
    expect(part.foundIn(NOTE.replace("text", "theirs"))).toBeNull();
    expect(part.foundIn(`new\n\n${NOTE}${NOTE}`)).toBeNull();
  });

  it("any edit, then another: only the part changes (random notes)", () => {
    fc.assert(fc.property(piece, piece, piece, piece, (before, first, second, after) => {
      const note = `${before}\n\n## Goals\n\nx\n\n## Next\n\n${after}`;
      const out = embedEditable(note, { heading: "Goals" })!.apply(`## Goals\n\n${first}`).apply(second).markdown;
      expect(out).toBe(`${before}\n\n${second}\n\n## Next\n\n${after}`);
    }));
  });

  it.each([
    ["inside another line, where the part was rewritten", "買豆漿\n\n記得買牛奶和蛋"],
    ["inside another line, where the part is gone", "記得買牛奶和蛋"],
    ["the start of its own line, typed on since", "買牛奶兩瓶\n\n記得買牛奶和蛋"],
  ])("does not take its words for itself: %s", (_name, changed) => {
    const part = embedEditable("買牛奶\n", { blockId: "m" }, [{ id: "m", from: 0, to: 3 }])!;
    expect(part.foundIn(changed)).toBeNull();
  });

  it.each([
    ["rewritten", "買豆漿\n\n買牛奶\n"],
    ["gone", "買牛奶\n"],
  ])("two paragraphs with the same words: its own %s since, the other is not written", (_name, changed) => {
    const part = embedEditable("買牛奶\n\n買牛奶\n", { blockId: "m" }, [{ id: "m", from: 0, to: 3 }])!;
    expect(part.foundIn(changed)).toBeNull();
  });

  it.each([
    ["a list item in a quote", "> - 買牛奶\n", 2],
    ["a quote's second paragraph", "> 一\n>\n> 買牛奶\n", 8],
  ])("finds %s after the note changed elsewhere", (_name, note, from) => {
    const part = embedEditable(note, { blockId: "m" }, [{ id: "m", from, to: note.length - 1 }])!;
    expect(part.foundIn(`new\n\n${note}`)!.apply(part.text.replace("牛奶", "雞蛋")).markdown).toBe(`new\n\n${note.replace("牛奶", "雞蛋")}`);
  });

  it("does not take the same words at another quote depth", () => {
    const part = embedEditable("> - a\n", { blockId: "m" }, [{ id: "m", from: 2, to: 5 }])!;
    expect(part.foundIn("- a\n")).toBeNull();
    expect(part.foundIn("> > - a\n")).toBeNull();
  });

  it("a changed note: writes its own part or nothing (random notes, equal blocks and quotes included)", () => {
    // Few words, so blocks repeat. `mine` is told apart from its equals by where it sits in the list, not by its words.
    const block = fc.record({ word: fc.constantFrom("a", "b"), quoted: fc.boolean() });
    const change = fc.constantFrom("rewrite", "delete", "add first", "add last");
    const write = (blocks: { word: string; quoted: boolean }[]) =>
      blocks.map((b) => `${b.quoted ? "> " : ""}- ${b.word}`).join("\n\nbetween\n\n");
    fc.assert(fc.property(fc.array(block, { minLength: 1, maxLength: 4 }), fc.nat(3), change, (blocks, pick, how) => {
      const own = pick % blocks.length;
      const note = write(blocks);
      const from = note.indexOf("- ", write(blocks.slice(0, own)).length);
      const part = embedEditable(note, { blockId: "m" }, [{ id: "m", from, to: from + 3 }])!;
      const changed = [...blocks];
      if (how === "rewrite") changed[own] = { ...changed[own]!, word: "theirs" };
      if (how === "delete") changed.splice(own, 1);
      if (how === "add first") changed.unshift({ word: "new", quoted: false });
      if (how === "add last") changed.push({ word: "new", quoted: false });
      const found = part.foundIn(write(changed));
      const touched = how === "rewrite" || how === "delete";
      const twice = blocks.filter((b) => b.word === blocks[own]!.word).length > 1;
      if (touched || twice) { expect(found).toBeNull(); return; }
      const want = [...changed];
      want[how === "add first" ? own + 1 : own] = { ...blocks[own]!, word: "mine" };
      expect(found!.apply("- mine").markdown).toBe(write(want));
    }), { numRuns: 1000 });
  });
});

describe("followIn: the part a box holds, in a newer version of the note", () => {
  const section = (note: string, heading = "Goals") => embedEditable(note, { heading })!;
  it("takes in what was added at the end of the section, and follows a rewrite inside it", () => {
    const held = section("## Goals\n\na\n\n## Next\n\nz\n");
    expect(held.followIn("## Goals\n\na\n\nb\n\n## Next\n\nz\n", [])!.text).toBe("## Goals\n\na\n\nb");
    expect(held.followIn("## Goals\n\nc\n\n## Next\n\nz\n", [])!.text).toBe("## Goals\n\nc");
  });
  it("cannot follow a heading that is now one of two, or a section that holds a second one", () => {
    expect(section("## Goals\n\na\n").followIn("## Goals\n\nb\n\n## Goals\n\nc\n", [])).toBeNull();
    const two = section("## Goals\n\na\n").apply("## Goals\n\na\n\n## Mine\n\nm");
    expect(two.followIn(two.markdown.replace("m\n", "theirs\n"), [])).toBeNull();
  });
  it("follows a block by its anchor, never shrinking to the first of the blocks it holds", () => {
    const one = embedEditable("one\n\nrest\n", { blockId: "k" }, [{ id: "k", from: 0, to: 3 }])!;
    expect(one.followIn("uno\n\nrest\n", [{ id: "k", from: 0, to: 3 }])!.text).toBe("uno");
    const two = one.apply("one\n\ntwo");
    expect(two.followIn("one\n\ntwo changed\n\nrest\n", [{ id: "k", from: 0, to: 3 }])).toBeNull();
  });
});
