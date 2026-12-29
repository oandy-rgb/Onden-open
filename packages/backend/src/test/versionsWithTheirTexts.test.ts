// spine/historyLayer.ts versionsWithTheirTexts: the history pages of a bundle regrouped for a device that decides row by row which versions it keeps. Each text
// version comes with the text it names, the bases come first, and nothing of the pages is left out (a drawing's version may be kept by the time a row is taken).
import { describe, expect, it } from "vitest";
import { addDays } from "@onden/markdown";
import { versionsWithTheirTexts, type HistoryItem } from "../spine/historyLayer.js";
import type { TypingMarks } from "../spine/typingMarks.js";

const note = "00000000-0000-4000-8000-000000000001";
const blob = (hash: string, content: string, more: { base?: true; inkOnly?: true } = {}): HistoryItem => ({ kind: "blob", hash, content, ...more });
const version = (key: string, unit: string, contentHash: string, typingMarks?: TypingMarks): HistoryItem => ({
  kind: "version",
  version: { noteId: note, unit, key, kind: "save", title: null, contentHash, at: "2026-12-26T00:00:00Z", wall: null, counter: null, ordinal: 0,
    recordedBy: note, authorKind: "user", authorId: null, restoredFrom: null, sourceName: null, positions: [], gen: 1, ...(typingMarks ? { typingMarks } : {}) },
});
const marksOf = (item: HistoryItem) => (item.kind === "version" ? item.version.typingMarks : undefined);

/** `days` of one note: 50 saves a day of about 300 characters, five writers a day, each save marking its writer (what the sender holds). */
function daysOfSaves(days: number, marked: boolean): HistoryItem[][] {
  const blobs: HistoryItem[] = [], versions: HistoryItem[] = [];
  for (let i = 0; i < days * 50; i++) {
    const day = addDays("2026-01-01", Math.floor(i / 50));
    const writer = `w-${day}-${i % 5}`.padEnd(40, "x");
    blobs.push(blob(`h${i}`, `save ${i} `.padEnd(300, "t")));
    versions.push(version(`k${i}`, "body", `h${i}`, marked ? { to: addDays(day, -30), of: [{ writer, n: i + 1, born: day, by: note, at: day }] } : undefined));
  }
  return [blobs, versions];
}
const sizeOf = (rows: HistoryItem[][]) => rows.reduce((n, row) => n + JSON.stringify(row).length, 0);
const keysOf = (rows: HistoryItem[][]) => rows.map((r) => r.map((i) => (i.kind === "version" ? `v:${i.version.key}` : i.kind === "blob" ? `b:${i.hash}` : `${i.kind}:${i.hash}`)));

describe("versionsWithTheirTexts", () => {
  it("puts the bases in the first row, and a text two versions name with each of their rows", () => {
    const pages = [
      [blob("t1", "x".repeat(6)), blob("base", "b", { base: true })],
      [version("k1", "body", "t1"), version("k2", "body", "t1")],
    ];
    expect(keysOf(versionsWithTheirTexts(pages, 5))).toEqual([["b:base", "b:t1", "v:k1"], ["b:t1", "v:k2"]]);
  });

  it("leaves out nothing else: a drawing's versions, chunks, manifests and the texts only they name stay, page by page and in order", () => {
    const chunk: HistoryItem = { kind: "ink_chunk", noteId: note, hash: "c1", content: "chunk" };
    const manifest: HistoryItem = { kind: "ink_manifest", noteId: note, hash: "m1", chunks: "c1" };
    const pages = [
      [blob("t1", "text"), blob("ink", "drawing", { inkOnly: true })],
      [chunk, manifest],
      [version("k1", "body", "t1"), version("i1", "ink_data", "ink"), version("i2", "ink_data", "m1")],
    ];
    const rows = versionsWithTheirTexts(pages);
    expect(keysOf(rows)).toEqual([["b:t1", "v:k1"], ["b:ink"], ["ink_chunk:c1", "ink_manifest:m1"], ["v:i1", "v:i2"]]);
    expect(rows.flat().length).toBe(pages.flat().length);
  });

  it("a year of one note's versions, five writers a day: the rows are about as large as without the typing marks", () => {
    const marked = versionsWithTheirTexts(daysOfSaves(365, true)), bare = versionsWithTheirTexts(daysOfSaves(365, false));
    expect(marked.flat().filter((i) => i.kind === "version").length).toBe(365 * 50);
    expect(sizeOf(marked)).toBeLessThan(sizeOf(bare) * 1.2);
    expect(marked.length).toBe(bare.length);
  });

  it("what a note took travels once in a row, on its first version there, with every writer of the last month", () => {
    const rows = versionsWithTheirTexts(daysOfSaves(60, true), 1024 * 1024);
    for (const row of rows) {
      const carried = row.filter((i) => marksOf(i));
      expect(carried.length).toBeLessThanOrEqual(1);
      if (carried.length) expect(carried[0]).toBe(row.find((i) => i.kind === "version"));
    }
    const marks = rows.flat().map(marksOf).find(Boolean)!;
    expect(marks.to).toBe(addDays(addDays("2026-01-01", 59), -30));
    expect(marks.of.length).toBe(31 * 5);
  });

  it("a row's size counts the marks it carries", () => {
    const marks: TypingMarks = { to: "2026-01-01", of: Array.from({ length: 20 }, (_, i) => ({ writer: `w${i}`, n: 1, born: "2026-01-02", by: note, at: "2026-01-02" })) };
    const pages = [[blob("t1", "aaaa"), blob("t2", "bbbb")], [version("k1", "body", "t1", marks), version("k2", "body", "t2")]];
    const rows = versionsWithTheirTexts(pages, JSON.stringify(marks).length);
    // the first row is full with the marks: the second version starts a row of its own, which carries them too
    expect(keysOf(rows)).toEqual([["b:t1", "v:k1"], ["b:t2", "v:k2"]]);
    expect(rows.map((row) => row.filter((i) => marksOf(i)).length)).toEqual([1, 1]);
  });
});
