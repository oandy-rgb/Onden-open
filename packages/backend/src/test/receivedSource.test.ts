// The rule for the source of a received attribute value (spine/stampedMerge/dbAttributeSource.ts): what the marks say, and what is taken when a write has none.
import { describe, expect, it } from "vitest";
import { receivedSource } from "../spine/stampedMerge/dbAttributeSource.js";
import type { Cell } from "../spine/stampedMerge/unit.js";

type ReceivedWrite = Parameters<typeof receivedSource>[0];
const cell = (seq: number, value: string, source?: string): Cell => ({
  stamp: { wall: seq, counter: 0, origin: "n", seq, author: "a", device: null }, saw: {}, deleted: false, value,
  ...(source === undefined ? {} : { meta: { source } }),
}) as Cell;
const created = cell(1, "");
/** The same, written by another node: a write concurrent with `cell`'s. */
const elsewhere = (seq: number, value: string, source: string): Cell => ({ ...cell(seq, value, source), stamp: { ...cell(seq, value).stamp, origin: "m" } });
/** A value write `win` new to this node, sent by a node whose row says `column`. */
const write = (win: Cell, over: Partial<ReceivedWrite> & { column?: string } = {}): ReceivedWrite => ({
  key: "stage", sender: "n", value: [win], star: [created], heldHere: [created], sentCells: [win], sent: { value: win.value, source: over.column ?? "frontmatter" }, ...over,
});

describe("receivedSource", () => {
  it("takes the winning write's mark, not the sender's column", () => {
    for (const source of ["ui", "frontmatter", "markdown", "dispatcher"]) {
      expect(receivedSource(write(cell(2, "x", source), { column: "markdown" }))).toBe(source);
    }
  });

  it("a hand write that holds the same value wins over the text's", () => {
    const win = cell(3, "x", "frontmatter");
    expect(receivedSource(write(win, { value: [win, elsewhere(2, "x", "ui")] }))).toBe("ui");
    expect(receivedSource(write(win, { value: [win, elsewhere(2, "other", "ui")] }))).toBe("frontmatter");
  });

  // A row removed and made again from the text keeps the stamp of the hand value it held before; the node that made it again says frontmatter.
  it("a hand write the winning node made before the winner does not count", () => {
    const win = cell(4, "x", "frontmatter");
    expect(receivedSource(write(win, { value: [win, cell(2, "x", "ui")] }))).toBe("frontmatter");
  });

  it("without a mark: the sender's column, only for a write that is new here and that the sender shows", () => {
    const win = cell(2, "x");
    expect(receivedSource(write(win, { column: "ui" }))).toBe("ui");
    expect(receivedSource(write(win, { heldHere: [created, win] }))).toBeNull();
    expect(receivedSource(write(win, { sentCells: [] }))).toBeNull();
    expect(receivedSource(write(win, { sent: { value: "other", source: "frontmatter" } }))).toBeNull();
    expect(receivedSource(write(win, { sent: undefined }))).toBeNull();
  });

  it("without a mark: the column of a node that only passed the write on is not taken", () => {
    const win = cell(2, "x");
    expect(receivedSource(write(win, { column: "ui", sender: "relay" }))).toBeNull();
    expect(receivedSource(write(cell(2, "x", "ui"), { sender: "relay" }))).toBe("ui"); // a mark says it itself
  });

  it("a mark it does not know is no mark and is never stored", () => {
    expect(receivedSource(write(cell(2, "x", "from-the-future"), { column: "ui" }))).toBe("ui");
    expect(receivedSource(write(cell(2, "x", "from-the-future"), { column: "from-the-future" }))).toBeNull();
    expect(receivedSource(write(cell(2, "x", "import"), { column: "ui" }))).toBe("ui");
  });

  it("a value that follows the creation takes the creation's mark", () => {
    const made = cell(1, "", "markdown");
    expect(receivedSource({ key: "stage", sender: "n", value: undefined, star: [made], heldHere: [], sentCells: [made], sent: { value: "x", source: "ui" } })).toBe("markdown");
  });
});
