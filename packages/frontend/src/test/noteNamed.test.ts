// A typed name points at a note only when a title is that name, as a [[link]]
// compares them: a merely similar note is never written into (capture's [[name,
// quick-add's @name).
import { describe, expect, it } from "vitest";
import type { ContentNode } from "../lib/api";
import { noteNamed } from "../lib/noteNamed";

const notes = (...titles: string[]) => titles.map((title, i): ContentNode => ({ id: `n${i}`, title, slug: `n${i}`, markdown: "", source_type: "manual", node_type: "content" }));
const any = () => true;

describe("noteNamed", () => {
  it("answers the note whose title is the name, in any case", () => {
    expect(noteNamed("data structures", notes("Data structures lab", "DATA Structures"), any)?.id).toBe("n1");
  });

  it("answers nothing when only similar titles exist", () => {
    expect(noteNamed("資料結構", notes("資料結構作業", "資料庫"), any)).toBeNull();
  });

  it("answers nothing when the exact note cannot hold what is written, not a similar one", () => {
    expect(noteNamed("people", notes("People", "People to call"), (id) => id !== "n0")).toBeNull();
  });

  it("finds titles a search would read as filters", () => {
    for (const title of ["CS:APP", "筆記 #1", "微積分 -1", "OR", "統計　作業"]) {
      expect(noteNamed(title, notes("other", title), any)?.id, title).toBe("n1");
    }
  });

  it("compares composed and decomposed accents, and spaces around a title, as a [[link]] does", () => {
    expect(noteNamed("caf\u00e9", notes(" Cafe\u0301 "), any)?.id).toBe("n0");
  });
});
