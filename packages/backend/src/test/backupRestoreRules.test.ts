// What a restore counts as a note's own content (services/backupRestore.ts). A merge compares it to decide between
// 「沒變」 and adding a second copy, so it must not depend on the order rows come back in, nor on values derived from the body.
// No database.

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { contentFingerprint, restoredAttribute } from "../services/backupRestore.js";

const set = (key: string, value: string, source = "ui") => ({ key, value, source });

describe("the attributes a restore writes back", () => {
  it("are the ones a person or a module set, with a value", () => {
    for (const source of ["ui", "explicit", "dispatcher"]) expect([source, restoredAttribute(set("color", "red", source))]).toEqual([source, true]);
    // Inline and frontmatter values come back with the body; `_` keys are system state.
    for (const a of [set("color", "red", "inline"), set("color", "red", "frontmatter"), set("color", ""), set("_published", "false")]) {
      expect([a, restoredAttribute(a)]).toEqual([a, false]);
    }
  });
});

describe("whether two notes hold the same content", () => {
  const attributes = fc.uniqueArray(fc.record({ key: fc.constantFrom("a", "b", "c", "A", "顏色"), value: fc.string(), source: fc.constantFrom("ui", "explicit", "inline") }), { selector: (a) => a.key });

  it("does not depend on the order of the attributes or on the ones the body brings back", () => {
    fc.assert(fc.property(fc.string(), fc.string(), attributes, (title, body, list) => {
      const print = contentFingerprint(title, body, list);
      expect(contentFingerprint(title, body, [...list].reverse())).toBe(print);
      expect(contentFingerprint(title, body, list.filter(restoredAttribute))).toBe(print);
      expect(contentFingerprint(title, body, [set("_task_status", "done"), ...list, set("zz", "from the text", "inline")])).toBe(print);
    }));
  });

  it("differs when the title, the body or a set value differs", () => {
    const base = contentFingerprint("t", "b", [set("a", "1")]);
    for (const other of [
      contentFingerprint("T", "b", [set("a", "1")]), contentFingerprint("t", "b ", [set("a", "1")]), contentFingerprint("t", "b", [set("a", "2")]),
      contentFingerprint("t", "b", [set("z", "1")]), contentFingerprint("t", "b", []),
    ]) expect(other).not.toBe(base);
  });
});
