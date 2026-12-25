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
});
