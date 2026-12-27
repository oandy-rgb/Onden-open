// spine/historyLayer.ts versionsWithTheirTexts: the history pages of a bundle regrouped for a device that decides row by row which versions it keeps. Each text
// version comes with the text it names, the bases come first, and nothing of the pages is left out (a drawing's version may be kept by the time a row is taken).
import { describe, expect, it } from "vitest";
import { versionsWithTheirTexts, type HistoryItem } from "../spine/historyLayer.js";

const note = "00000000-0000-4000-8000-000000000001";
const blob = (hash: string, content: string, more: { base?: true; inkOnly?: true } = {}): HistoryItem => ({ kind: "blob", hash, content, ...more });
const version = (key: string, unit: string, contentHash: string): HistoryItem => ({
  kind: "version",
  version: { noteId: note, unit, key, kind: "save", title: null, contentHash, at: "2026-12-26T00:00:00Z", wall: null, counter: null, ordinal: 0,
    recordedBy: note, authorKind: "user", authorId: null, restoredFrom: null, sourceName: null, positions: [], gen: 1 },
});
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
});
