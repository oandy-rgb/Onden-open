// @vitest-environment jsdom
// An embed box typed into while the note changes elsewhere, in any order: what is typed lands at the caret, and no
// line written elsewhere or typed here goes missing (it is in the note, or waits for a decision).
// Real: EmbedEditSheet, useCardDraft, @onden/markdown's embed part. Faked: the server, which applies a save as the lines
// it changed from its base and, when one of those was changed elsewhere too, keeps theirs and sets mine aside.

import "../helpers/offlineNetwork";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContentNode } from "../../lib/api";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";

const saveNoteBody = vi.fn<(...args: unknown[]) => Promise<void>>();
vi.mock("../../lib/data/draftActions", async (original) => ({
  ...await original<typeof import("../../lib/data/draftActions")>(), saveNoteBody,
}));
const { resetAppState, setData } = await import("../../lib/appStore");
const { resetDrawingCache } = await import("../../lib/embedSources");
const { holdAnchored } = await import("../helpers/anchoredText");
const { default: EmbedEditSheet } = await import("../../components/EmbedEditSheet");

afterEach(() => { cleanup(); vi.useRealTimers(); });

type Op = "type" | "before" | "after" | "sameHead" | "sameTail" | "outside" | "pause";
const op = fc.constantFrom<Op>("type", "type", "before", "after", "sameHead", "sameTail", "outside", "pause");

async function play(ops: readonly Op[], kind: "block" | "heading"): Promise<void> {
  try { await run(ops, kind); } finally { cleanup(); vi.useRealTimers(); }
}

async function run(ops: readonly Op[], kind: "block" | "heading"): Promise<void> {
  resetAppState(); resetDrawingCache(); saveNoteBody.mockReset();
  vi.useFakeTimers();
  // `|` in neither text: the typed words go right after CARET, wherever the others' edits move it.
  let lines = kind === "block" ? ["top", "CARET end ^k", "tail"] : ["## G", "up", "CARET end", "down", "## Other", "tail"];
  let server = "";
  const publish = () => act(() => {
    server = holdAnchored("s1", lines.join("\n\n"));
    setData((d) => ({ ...d, nodes: [{ id: "s1", title: "S", slug: "s", markdown: server, node_type: "content" } as unknown as ContentNode] }));
  });
  const anchorIt = (text: string[]) => text.map((l) => (kind === "block" && l.includes("CARET") ? `${l} ^k` : l));
  const waiting: string[] = [];
  saveNoteBody.mockImplementation(async (...args: unknown[]) => {
    const split = (s: unknown) => (s as string).split("\n\n");
    const mine = split(args[1]), base = split(args[2]);
    const now = lines.map((l) => l.replace(" ^k", ""));
    base.forEach((was, i) => {
      if (mine[i] === was) return;
      const at = now.indexOf(was);
      if (at < 0) waiting.push(mine[i]!);
      else now[at] = mine[i]!;
    });
    lines = anchorIt(now);
    await publish();
  });
  await publish();
  const embed = { node: { id: "s1", title: "S", markdown: server }, kind, blockId: kind === "block" ? "k" : null, heading: kind === "heading" ? "G" : null, label: "S" };
  const view = render(<EmbedEditSheet embed={embed as never} hostNodeId="host" canEdit onOpenSource={() => {}} onClose={() => {}} />);
  await act(() => vi.advanceTimersByTimeAsync(50));
  const box = view.getByLabelText("Source text") as HTMLTextAreaElement;
  const pause = () => act(() => vi.advanceTimersByTimeAsync(5_000));
  const start = box.value.indexOf("CARET") + "CARET".length;
  box.setSelectionRange(start, start);
  let typed = "", n = 0;
  const elsewhere: string[] = [];
  const rewrite = (match: (line: string) => boolean, to: (line: string, word: string) => string) => {
    const word = `e${n}.`;
    const at = lines.findIndex(match);
    if (at < 0) return;
    elsewhere.push(word);
    lines = lines.map((l, i) => (i === at ? to(l, word) : l));
  };
  for (const next of ops) {
    n++;
    if (next === "type") {
      const at = box.selectionStart;
      const word = ` t${n}.`;
      // right after the words typed so far that are still there (a line changed on both sides goes back to theirs)
      const held = /CARET(?: t\d+\.)*/.exec(box.value)!;
      expect(at, JSON.stringify(box.value)).toBe(held.index + held[0].length);
      typed += word;
      await act(async () => { fireEvent.change(box, { target: { value: box.value.slice(0, at) + word + box.value.slice(at) } }); });
      box.setSelectionRange(at + word.length, at + word.length);
    } else if (next === "pause") await pause();
    else {
      if (next === "before") rewrite((l) => l === (kind === "block" ? "top" : "up") || l.startsWith(kind === "block" ? "top " : "up "), (l, w) => `${w} ${l}`);
      else if (next === "after") rewrite((l) => l.startsWith(kind === "block" ? "tail" : "down"), (l, w) => `${l} ${w}`);
      else if (next === "outside") rewrite((l) => l.startsWith("tail"), (l, w) => `${l} ${w}`);
      else if (next === "sameHead") rewrite((l) => l.includes("CARET"), (l, w) => `${w} ${l}`);
      else rewrite((l) => l.includes("CARET"), (l, w) => l.replace(/( \^k)?$/, ` ${w}$1`));
      await publish();
      await act(() => vi.advanceTimersByTimeAsync(10));
    }
  }
  await pause(); await pause();
  const all = [server, ...waiting].join("\n");
  expect(elsewhere.filter((w) => !server.includes(w)), server).toEqual([]);
  expect(typed.split(" ").filter((w) => w && !all.includes(w)), all).toEqual([]);
}

describe("an embed box typed into while the note changes elsewhere, in any order", () => {
  it("types at the caret and loses no words", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 2, maxLength: 10 }), fc.constantFrom("block" as const, "heading" as const), play),
      { seed: PROPS_SEED, numRuns: Math.ceil(PROPS_RUNS / 2) },
    );
  }, 60_000);
});
