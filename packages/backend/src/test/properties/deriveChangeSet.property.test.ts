// Every node derives the change between two texts by itself, and the anchors of a merged view stand where that change puts them: the
// answer may not depend on what the derivation skips to be fast. So it is compared with the plain way: jsdiff over all lines, and for
// the editor's own change, applied to the whole text.
import { ChangeSet, Text } from "@codemirror/state";
import { diffArrays } from "diff";
import fc from "fast-check";
import { expect, it } from "vitest";
import { deriveChangeSet, verifiedEditorChanges } from "../../services/blockAnchors/changes.js";
import { check } from "../helpers/propsConfig.js";

// few different lines, so that they repeat; blank lines, a lone line break, a line that starts another
const line = fc.constantFrom("", "", "a", "b", "aa", "ab", "\n", "- x", "字", "a\r", " ");
const text = fc.tuple(fc.array(line, { maxLength: 14 }), fc.constantFrom("", "\n")).map(([lines, end]) => lines.join("\n") + end);
/** Two texts that mostly share their start and their end, as a save's do. */
const pair = fc.tuple(text, text, text, text).map(([start, was, is, end]) => [start + was + end, start + is + end] as const);

const splitLines = (t: string) => t.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** The change by a line diff of the whole texts, each changed stretch derived alone. */
function plainly(before: string, after: string): ChangeSet {
  const changes: Array<{ from: number; to: number; insert: Text }> = [];
  let at = 0, was = "", is = "";
  const close = () => {
    if (was || is) deriveChangeSet(was, is).iterChanges((from, to, _fromB, _toB, insert) => changes.push({ from: at + from, to: at + to, insert }), true);
    at += was.length;
    was = is = "";
  };
  for (const part of diffArrays(splitLines(before), splitLines(after))) {
    const value = part.value.join("");
    if (part.removed) was += value;
    else if (part.added) is += value;
    else { close(); at += value.length; }
  }
  close();
  return ChangeSet.of(changes, before.length);
}

/** One line rewritten among lines that repeat: what is answered without a diff. */
const oneLine = fc.tuple(text, line, line, text).map(([start, was, is, end]) => {
  const before = start && !start.endsWith("\n") ? `${start}\n` : start;
  return [`${before}${was}\n${end}`, `${before}${is}\n${end}`] as const;
});

it("one line rewritten: the derived change is the one a diff of every line gives", () => {
  check(fc.property(oneLine, ([before, after]) => {
    expect(deriveChangeSet(before, after).toJSON()).toEqual(plainly(before, after).toJSON());
  }));
});

it("the derived change is the one a diff of every line gives", () => {
  check(fc.property(pair, ([before, after]) => {
    expect(deriveChangeSet(before, after).toJSON()).toEqual(plainly(before, after).toJSON());
  }));
});

it("the editor's change is believed exactly when it turns the old text into the new", () => {
  // the change of one pair, asked about texts that may be one character off
  const off = fc.option(fc.tuple(fc.nat(60), fc.constantFrom("z", "\n")), { nil: null });
  const changed = (t: string, how: [number, string] | null) => (how && how[0] < t.length ? t.slice(0, how[0]) + how[1] + t.slice(how[0] + 1) : t);
  check(fc.property(pair, off, off, ([before, after], offBefore, offAfter) => {
    const changes = deriveChangeSet(before, after);
    const old = changed(before, offBefore), now = changed(after, offAfter);
    const turns = changes.apply(Text.of(old.split("\n"))).toString() === now;
    expect(verifiedEditorChanges(changes.toJSON(), old, now) !== null).toBe(turns);
  }));
});
