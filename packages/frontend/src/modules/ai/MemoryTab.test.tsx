import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { afterEach } from "vitest";
import type { NoteMemory } from "@onden/contract";

const memories = vi.hoisted(() => vi.fn());
const editText = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock("../../lib/data", async (original) => {
  const real = await original<typeof import("../../lib/data")>();
  return { ...real, reads: { ...real.reads, agentMentions: { ...real.reads.agentMentions, memories } }, drafts: { editText } };
});
vi.mock("../../lib/appStore", async (original) => ({ ...await original<typeof import("../../lib/appStore")>(), addToast: toast, getNode: () => undefined }));

vi.mock("../../lib/spaces", async (original) => ({ ...await original<typeof import("../../lib/spaces")>(), useSpaces: () => ({ spaces: [], loaded: true }) }));

import MemoryTab from "./MemoryTab";
import { replaceAllAnchors, type NoteAnchor } from "../../lib/blockAnchorStore";

const item: NoteMemory = { note_id: "n1", title: "讀書計畫", space_id: "s1", block_id: "b1", text: "作業交 PDF 檔", carried: true };
const answer = (list: NoteMemory[]) => ({ memories: list, limits: { items: 50, chars: 4000 } });

describe("the 記憶 tab", () => {
  beforeEach(() => { memories.mockReset(); editText.mockReset(); toast.mockReset(); });
  afterEach(() => { cleanup(); replaceAllAnchors([]); });

  it("says how to remember something when there is nothing", async () => {
    memories.mockResolvedValue(answer([]));
    render(<MemoryTab online onOpenNode={() => {}} />);
    expect(await screen.findByText(/\{\{memory\}\}/)).toBeTruthy();
  });

  it("forgets a paragraph by taking its word off, and undo writes it back", async () => {
    memories.mockResolvedValue(answer([item]));
    let body = "別的\n\n作業交 PDF 檔 {{memory}}\n";
    editText.mockImplementation(async (_id: string, change: (text: string) => string) => { body = change(body); return "applied"; });
    render(<MemoryTab online onOpenNode={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /Forget/ }));
    await waitFor(() => expect(body).toBe("別的\n\n作業交 PDF 檔\n"));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(screen.queryByText("作業交 PDF 檔")).toBeNull();
    (toast.mock.calls[0]![2] as { onClick: () => void }).onClick();
    await waitFor(() => expect(body).toBe("別的\n\n作業交 PDF 檔 {{memory}}\n"));
  });

  /** The list over `body`, with the rows pressed in it writing to it. */
  function shown(initial: string, rows: NoteMemory[], onOpenNode = vi.fn()) {
    const note = { body: initial, onOpenNode };
    memories.mockResolvedValue(answer(rows));
    editText.mockImplementation(async (_id: string, change: (text: string) => string) => { note.body = change(note.body); return "applied"; });
    render(<MemoryTab online onOpenNode={onOpenNode} />);
    return note;
  }
  const undo = () => (toast.mock.calls[0]![2] as { onClick: () => void }).onClick();
  const anchor = (id: string, from: number, quote: string): NoteAnchor =>
    ({ anchor_id: id, note_id: "n1", from, to: from + quote.length, quote, status: "valid" }) as NoteAnchor;
  const long = { ...item, block_id: "b1", text: "作業交 PDF 檔，檔名寫學號" };
  const short = { ...item, block_id: "b2", text: "作業交 PDF 檔" };
  const both = "作業交 PDF 檔，檔名寫學號 {{memory}}\n\n作業交 PDF 檔 {{memory}}\n";

  it.each(["with their anchors", "without anchors"])("forgets and restores the pressed one of two paragraphs that start alike, %s", async (how) => {
    if (how === "with their anchors") replaceAllAnchors([anchor("b1", 0, long.text), anchor("b2", both.indexOf("\n\n") + 2, short.text)]);
    const note = shown(both, how === "with their anchors" ? [long, short] : [{ ...long, block_id: null }, { ...short, block_id: null }]);
    fireEvent.click((await screen.findAllByRole("button", { name: /Forget/ }))[1]!);
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(note.body).toBe("作業交 PDF 檔，檔名寫學號 {{memory}}\n\n作業交 PDF 檔\n");
    undo();
    await waitFor(() => expect(note.body).toBe(both));
  });

  it("does not write the word on a longer paragraph when it undoes", async () => {
    const note = shown("作業規定如下\n\n作業 {{memory}}\n", [{ ...item, block_id: null, text: "作業" }]);
    fireEvent.click(await screen.findByRole("button", { name: /Forget/ }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    undo();
    await waitFor(() => expect(note.body).toBe("作業規定如下\n\n作業 {{memory}}\n"));
  });

  it("tells two paragraphs with the same words apart by their anchors", async () => {
    const twice = "交報告 {{memory}}\n\n交報告 {{memory}}\n";
    replaceAllAnchors([anchor("b1", 0, "交報告"), anchor("b2", twice.indexOf("\n\n") + 2, "交報告")]);
    const note = shown(twice, [{ ...item, block_id: "b1", text: "交報告" }, { ...item, block_id: "b2", text: "交報告" }]);
    fireEvent.click((await screen.findAllByRole("button", { name: /Forget/ }))[1]!);
    await waitFor(() => expect(note.body).toBe("交報告 {{memory}}\n\n交報告\n"));
  });

  it("opens the note instead of guessing between two paragraphs with the same words", async () => {
    const twice = "交報告 {{memory}}\n\n交報告 {{memory}}\n";
    const note = shown(twice, [{ ...item, block_id: null, text: "交報告" }]);
    fireEvent.click(await screen.findByRole("button", { name: /Forget/ }));
    await waitFor(() => expect(note.onOpenNode).toHaveBeenCalledWith("n1"));
    expect(note.body).toBe(twice);
    expect(toast.mock.calls[0]![0]).not.toMatch(/Forgotten/);
  });

  it("forgets a long paragraph the list cut short, and a task line", async () => {
    const words = "很".repeat(700);
    const note = shown(`${words} {{memory}}\n\n- [ ] 交 **報告** {{memory}}\n`, [{ ...item, block_id: null, text: words.slice(0, 600) }]);
    fireEvent.click(await screen.findByRole("button", { name: /Forget/ }));
    await waitFor(() => expect(note.body).toBe(`${words}\n\n- [ ] 交 **報告** {{memory}}\n`));
  });

  it("shows the words without their Markdown marks", async () => {
    memories.mockResolvedValue(answer([{ ...item, block_id: "b1", text: "- [ ] 交 **報告**" }, { ...item, block_id: "b2", text: "# 規定" }]));
    render(<MemoryTab online onOpenNode={() => {}} />);
    expect(await screen.findByText("交 報告")).toBeTruthy();
    expect(screen.getByText("規定")).toBeTruthy();
  });
});
