// @vitest-environment jsdom
// 段落引用的安全網: 被引用次數（編輯器的數字、刪除提示）、複製的段落連結貼上時才綁定到那一段 (lib/blockSafety).

// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react";


vi.mock("../lib/data/onlineWrite", async (importOriginal) => ({ ...await importOriginal<typeof import("../lib/data/onlineWrite")>(), sendWrite: vi.fn() }));

const { reads, blockLinkWriter } = await import("../lib/data");
const { editorBlocks } = await import("../lib/editorBlocks");
const { editorAnchors, setEditorAnchors } = await import("../lib/editorAnchors");
const { replaceAllAnchors } = await import("../lib/blockAnchorStore");
const { useBlockCitations } = await import("../hooks/useBlockCitations");
const { editorCitations, setCitations, removedCitedCounts } = await import("../lib/blockSafety");
const { groupCitations, citationCount } = await import("../lib/blockSafety");
const { pasteBlockLink } = await import("../lib/blockSafety");
const { recentBlocksStore } = await import("../lib/recentBlocksStore");
const { resetDrawingCache } = await import("../lib/embedSources");
const { getAppState, resetAppState } = await import("../lib/appStore");
const { default: BlockCitationsMenu } = await import("../components/BlockCitationsMenu");

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const row = (block_ref: string, source_title: string, uses = 1) => ({ block_ref, source_id: `id-${source_title}`, source_title, uses, link: "[[x]]" });
const toasts = () => getAppState().toasts;

beforeEach(() => { resetAppState(); recentBlocksStore.save([]); });
afterEach(() => { vi.restoreAllMocks(); resetDrawingCache(); replaceAllAnchors([]); });

describe("citation rows", () => {
  it("group by paragraph and count every citing place", () => {
    const grouped = groupCitations([row("a", "One"), row("a", "Two", 2), row("b", "One")]);
    expect(citationCount(grouped.get("a"))).toBe(3);
    expect(citationCount(grouped.get("b"))).toBe(1);
    expect(citationCount(grouped.get("none"))).toBe(0);
  });
});

describe("the numbers of the open note", () => {
  it("are asked again a moment after paragraph anchors change, so a new link is warned about too", async () => {
    vi.useFakeTimers();
    try {
      const ask = vi.spyOn(reads.notes, "blockCitations").mockResolvedValueOnce([]).mockResolvedValue([row("c1", "One")]);
      const { result, unmount } = renderHook(() => useBlockCitations("n1", true));
      await act(() => vi.advanceTimersByTimeAsync(600));
      expect(result.current).toEqual([]);
      await act(async () => { replaceAllAnchors([]); await vi.advanceTimersByTimeAsync(1500); });
      expect(ask).toHaveBeenCalledTimes(2);
      expect(result.current).toEqual([row("c1", "One")]);
      ask.mockResolvedValue(null); // the server cannot answer: the warning keeps what it knows
      await act(async () => { replaceAllAnchors([]); await vi.advanceTimersByTimeAsync(1500); });
      expect(result.current).toEqual([row("c1", "One")]);
      unmount();
    } finally { vi.useRealTimers(); }
  });
});

describe("the editor's number and the delete notice", () => {
  // The paragraphs' identity is an anchor (the text has no id): c1 is the first paragraph, p2 the second.
  const doc = "cited paragraph\n\nplain paragraph\n";
  const anchors = [{ id: "c1", from: 0, to: 15 }, { id: "p2", from: doc.indexOf("plain"), to: doc.indexOf("plain") + 15 }];
  function editor(rows = [row("c1", "One"), row("c1", "Two")], text = doc) {
    const open = vi.fn();
    const view = new EditorView({
      state: EditorState.create({ doc: text, extensions: [history(), editorBlocks, editorAnchors(() => "n1"), editorCitations(open)] }),
      parent: document.body,
    });
    view.dispatch({ effects: [setEditorAnchors.of(anchors), setCitations.of(rows)] });
    return { view, open };
  }

  it("shows the count only on the cited paragraph, and a tap lists them", () => {
    const { view, open } = editor();
    const badges = view.dom.querySelectorAll<HTMLElement>(".cm-block-cited");
    expect([...badges].map((b) => b.textContent)).toEqual(["2"]);
    badges[0]!.click();
    expect(open).toHaveBeenCalledWith("c1", badges[0]);
    view.destroy();
  });

  it("deleting the cited paragraph says how many places cite it, with Undo that brings it back", () => {
    const { view } = editor();
    const from = 0, to = "cited paragraph".length;
    view.dispatch({ changes: { from, to }, userEvent: "delete.selection" });
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]!.message).toBe("This paragraph has 2 citations");
    toasts()[0]!.action!.onClick();
    expect(view.state.doc.toString()).toBe(doc);
    view.destroy();
  });

  it("an uncited paragraph deletes silently, and so does typing in the cited one", () => {
    const { view } = editor();
    const at = doc.indexOf("plain");
    view.dispatch({ changes: { from: at, to: at + "plain paragraph".length }, userEvent: "delete.selection" });
    view.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.type" });
    expect(toasts()).toHaveLength(0);
    view.destroy();
  });

  it("undo of the delete itself raises no new notice, and the Undo button refuses after later edits", () => {
    const { view } = editor();
    view.dispatch({ changes: { from: 0, to: "cited paragraph".length }, userEvent: "delete.selection" });
    const action = toasts()[0]!.action!;
    view.dispatch({ changes: { from: 0, insert: "later " }, userEvent: "input.type" });
    action.onClick();
    expect(toasts().at(-1)!.message).toMatch(/edited since/);
    expect(view.state.doc.toString()).toContain("later");
    undo(view); // the editor's own undo
    expect(toasts().filter((t) => t.message.includes("citation"))).toHaveLength(1);
    view.destroy();
  });

  it("removedCitedCounts counts a paragraph only once all its text is gone", () => {
    const { view } = editor();
    const seen: number[][] = [];
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.updateListener.of((u) => { seen.push(removedCitedCounts(u)); })) });
    view.dispatch({ changes: { from: 0, to: 6 }, userEvent: "delete.selection" }); // part of the words
    expect(seen.flat()).toEqual([]);
    view.dispatch({ changes: { from: 0, to: 9 }, userEvent: "delete.selection" }); // the rest
    expect(seen.flat()).toEqual([2]);
    view.destroy();
  });

  it("a cut and paste inside the note moves the number with the paragraph, with no notice", () => {
    const { view } = editor();
    const cut = new Event("cut") as ClipboardEvent;
    view.dispatch({ selection: { anchor: 0, head: 15 } });
    view.contentDOM.dispatchEvent(cut);
    view.dispatch({ changes: { from: 0, to: 15 }, userEvent: "delete.cut" });
    expect(toasts()).toHaveLength(1); // the cut itself is a deletion; the paste brings it back
    const at = view.state.doc.length;
    view.dispatch({ changes: { from: at, insert: "cited paragraph" }, userEvent: "input.paste" });
    expect([...view.dom.querySelectorAll(".cm-block-cited")].map((b) => b.textContent)).toEqual(["2"]);
    view.destroy();
  });
});

describe("the citing-notes list", () => {
  it("lists each note, and picking one hands it back", () => {
    const anchor = document.createElement("button");
    document.body.append(anchor);
    const onPick = vi.fn();
    const { getByText } = render(<BlockCitationsMenu rows={[row("c1", "One"), row("c1", "Two", 2)]} anchor={anchor} onPick={onPick} onClose={() => {}} />);
    expect(getByText(/Cited here 3 times/)).toBeTruthy();
    fireEvent.click(getByText(/Two/));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ source_title: "Two" }));
  });
});

describe("a copied part link is bound to its paragraph when pasted into Onden", () => {
  const view = (doc: string) => new EditorView({ state: EditorState.create({ doc, extensions: [history()] }), parent: document.body });
  const copied = async (doc: string, caret: number, title = "Source") => {
    const { copyBlockLink, bindEditorNote } = await import("../lib/editorParagraphActions");
    const v = view(doc);
    bindEditorNote(v, () => "n1");
    const write = vi.fn(async (_t: string) => {});
    const result = await copyBlockLink(v, caret, title, write);
    return { v, write, result };
  };
  const ctx = (noteId: string | undefined, on: EditorView | null = null) => ({ noteId, stillOn: () => on });

  it("copying writes nothing into the note it is copied from and puts the link, by its words, on the clipboard", async () => {
    const { v, write, result } = await copied("alpha\n\nsecond words here\n", 10);
    expect(v.state.doc.toString()).toBe("alpha\n\nsecond words here\n");
    expect(write).toHaveBeenCalledWith("[[Source/second words here]]");
    expect(result).toEqual({ link: "[[Source/second words here]]", copied: true });
    v.destroy();
  });

  it("a heading is copied too, a quote is not", async () => {
    const heading = await copied("# Plan\n\nbody\n", 3);
    expect(heading.result?.link).toBe("[[Source/Plan]]");
    heading.v.destroy();
    const quote = await copied("> quoted", 3);
    expect(quote.result).toBeNull();
    quote.v.destroy();
  });

  it("pasting it into a note puts the text in as one edit and asks the server to bind it", async () => {
    const { v: source } = await copied("alpha\n\nsecond words here\n", 10);
    const bind = vi.spyOn(blockLinkWriter, "bind").mockResolvedValue({ anchorId: "x1", link: "Source/second words here", linkText: "second words here" });
    const v = view("elsewhere ");
    v.dispatch({ selection: { anchor: 10 } });
    expect(pasteBlockLink(v, "[[Source/second words here]]", ctx("n2", v))).toBe(true);
    expect(v.state.doc.toString()).toBe("elsewhere [[Source/second words here]]");
    expect(bind).toHaveBeenCalledWith("n2", "n1", { at: 7, seenText: "second words here", suggestedText: "second words here" });
    undo(v);
    expect(v.state.doc.toString()).toBe("elsewhere ");
    v.destroy(); source.destroy();
  });

  it("when the server settled on other words the pasted text follows them", async () => {
    const { v: source } = await copied("alpha\n\nsecond words here\n", 10);
    vi.spyOn(blockLinkWriter, "bind").mockResolvedValue({ anchorId: "x1", link: "Source/second words here 2", linkText: "second words here 2" });
    const v = view("");
    pasteBlockLink(v, "[[Source/second words here]]", ctx("n2", v));
    await waitFor(() => expect(v.state.doc.toString()).toBe("[[Source/second words here 2]]"));
    v.destroy(); source.destroy();
  });

  it("other text, another link or a note-less editor is not handled", async () => {
    const { v: source } = await copied("alpha\n\nsecond words here\n", 10);
    const bind = vi.spyOn(blockLinkWriter, "bind").mockResolvedValue(null);
    expect(pasteBlockLink(view(""), "just text", ctx("n2"))).toBe(false);
    expect(pasteBlockLink(view(""), "[[Source/another paragraph]]", ctx("n2"))).toBe(false);
    expect(pasteBlockLink(view(""), "[[Source/second words here]]", ctx(undefined))).toBe(false);
    expect(bind).not.toHaveBeenCalled();
    source.destroy();
  });
});
