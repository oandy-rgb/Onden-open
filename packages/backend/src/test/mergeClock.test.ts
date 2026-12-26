// A body merge is computed by every node for itself, so it must read its input only: no clock.
import { fixedCase } from "./helpers/propsConfig.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mergeBody, makeInversePatch, rebuildFromUnchangedBody, rebuildPreEventBody } from "../services/eventLog/index.js";

const RealDate = Date;
/** A machine so slow that every look at the clock finds a minute gone. */
function slowMachine() {
  let now = 0;
  vi.stubGlobal("Date", class extends RealDate { override getTime() { return (now += 60_000); } });
}
afterEach(() => { vi.unstubAllGlobals(); });

const lines = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => `${line(i)}\n`).join("");

describe("merging does not read the clock", () => {
  // Every second line rewritten on one side, one other line on the other: they merge cleanly.
  // No line is held only once, so the line diff has no anchors and has to search.
  const base = lines(200, (i) => `line ${i % 100}`);
  const incoming = lines(200, (i) => (i % 2 ? `rewritten ${i}` : `line ${i % 100}`));
  const current = lines(200, (i) => (i === 100 ? "edited elsewhere" : `line ${i % 100}`));

  it("gives a slow and a fast machine the same merge", () => {
    const fast = mergeBody(base, incoming, current);
    slowMachine();
    expect(mergeBody(base, incoming, current)).toEqual(fast);
    expect(fast.clean).toBe(true);
  });

  it("cuts the same inverse patch, and knows it again", () => {
    const fast = makeInversePatch(base, incoming);
    slowMachine();
    expect(makeInversePatch(base, incoming)).toBe(fast);
    expect(rebuildFromUnchangedBody(incoming, fast)).toBe(base);
  });
});

describe("past the limit on how much differs", { timeout: 60_000 }, () => {
  // 12,000 lines rewritten: 24,000 line edits between two long stretches, more than twice what is searched for.
  const base = lines(12_000, (i) => `old ${i}`);
  const rewrite = lines(12_000, (i) => `new ${i}`);

  it("is a conflict that keeps both texts", () => {
    const current = base.replace("old 6000\n", "old 6000, edited\n");
    const out = mergeBody(base, rewrite, current);
    expect(out.clean).toBe(false);
    expect(out.merged).toBe(rewrite);
    expect(out.conflicts.map((c) => c.current).join("")).toContain("old 6000, edited\n");
  });

  it("still lands a change outside the rewritten stretch", () => {
    const tail = "kept\nlast\n";
    const out = mergeBody(base + tail, rewrite + tail, base + "kept\nlast, edited\n");
    expect(out).toEqual({ merged: rewrite + "kept\nlast, edited\n", clean: true, conflicts: [] });
  });

  it("round-trips the inverse patch", () => {
    const patch = makeInversePatch(base, rewrite);
    expect(rebuildFromUnchangedBody(rewrite, patch)).toBe(base);
  });
});

// The limit is one for the whole diff: with one for each stretch, a long note changed in many places held the server for
// a minute (each stretch under the limit, their sum without one). Counted by what comes out, not by the time it takes.
describe("the limit is shared by all the stretches of one diff", { timeout: 60_000 }, () => {
  let seed = fixedCase(1, "the texts whose exact and cut stretches are checked by name");
  const letters = (n: number) => Array.from({ length: n }, () => {
    seed = (seed * 48271) % 2147483647;
    return String.fromCharCode(97 + (seed % 20));
  }).join("");
  /** Every eighth letter changed: many edits, close together. */
  const changed = (text: string) => text.replace(/(.{7})./gs, "$1#");

  it("many stretches, each small enough alone: the first are cut exactly, the last no more", () => {
    const stretches = Array.from({ length: 12 }, () => letters(10_000));
    const kept = stretches.map(() => letters(21_000));
    const note = (of: (text: string) => string) => stretches.map((text, i) => `${of(text)}\n${kept[i]!}\n`).join("");
    const patch = makeInversePatch(note((text) => text), note(changed));
    // a stretch cut whole is one run of all its letters but the start and end both texts share
    const whole = stretches.map((text) => patch.includes(text.slice(8, -8)));
    expect(whole[0]).toBe(false);
    expect(whole.filter(Boolean).length).toBeGreaterThan(6);
    expect(rebuildPreEventBody(note(changed), patch)).toBe(note((text) => text));
  });

  // Few positions to look at in each, but thousands of pieces: joining them held the server longer than finding them.
  it("many short stretches: the pieces count, not only the search for them", () => {
    const stretches = Array.from({ length: 400 }, () => letters(400));
    const kept = stretches.map(() => letters(700));
    const note = (of: (text: string) => string) => stretches.map((text, i) => `${of(text)}\n${kept[i]!}\n`).join("");
    const patch = makeInversePatch(note((text) => text), note(changed));
    const whole = stretches.map((text) => patch.includes(text.slice(8, -8)));
    expect(whole[0]).toBe(false);
    expect(whole.filter(Boolean).length).toBeGreaterThan(100);
    expect(rebuildPreEventBody(note(changed), patch)).toBe(note((text) => text));
  });

  it("a small edit after a rewritten stretch is still cut exactly", () => {
    const [first, kept, last] = [letters(20_000), letters(41_000), letters(400)];
    const patch = makeInversePatch(`${first}\n${kept}\n${last}\n`, `${letters(20_000)}\n${kept}\n${changed(last)}\n`);
    expect(patch).toContain(`+${first}`);
    expect(patch).not.toContain(last);
  });
});

describe("a long paste is not past the limit", () => {
  it("is cut exactly, so a change elsewhere merges cleanly", () => {
    const old = lines(20, (i) => `line ${i}`);
    const pasted = lines(30_000, (i) => `pasted ${i}`);
    const out = mergeBody(old, `${old.replace("line 2\n", "line two\n")}${pasted}`, old.replace("line 9\n", "line nine\n"));
    expect(out).toEqual({ merged: `${old.replace("line 2\n", "line two\n").replace("line 9\n", "line nine\n")}${pasted}`, clean: true, conflicts: [] });
  });
});
