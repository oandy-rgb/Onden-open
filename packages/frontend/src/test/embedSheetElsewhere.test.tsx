// @vitest-environment jsdom
// The note behind an open embed sheet is rewritten elsewhere (another device, another person, another tab): the box
// follows it while nothing is unsent, so what is typed next builds on the new words; typed before that, the save
// carries the old text as its base and the server asks (never a quiet overwrite).

import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ContentNode } from "../lib/api";

const saveNoteBody = vi.fn(async (..._args: unknown[]) => {});
vi.mock("../lib/data/draftActions", async (original) => ({
  ...await original<typeof import("../lib/data/draftActions")>(), saveNoteBody,
}));
let waiting = 0;
const requestOpenAt = vi.fn();
vi.mock("../hooks/DecisionsContext", () => ({
  useDecisionsContext: () => ({ decisions: { byNote: new Map(waiting ? [["s1", { bodyConflicts: waiting }]] : []) }, requestOpenAt }),
}));

const { resetAppState, setData } = await import("../lib/appStore");
const { resetDrawingCache } = await import("../lib/embedSources");
const { holdAnchored, anchored } = await import("./helpers/anchoredText");
const { default: EmbedEditSheet } = await import("../components/EmbedEditSheet");

const OLD = "Same.\n\nMiddle.\n\nSame. ^k\n\n## Goals\n\nRead one.";
const row = (markdown: string) => ({ id: "s1", title: "Source", slug: "source", markdown, node_type: "content" }) as unknown as ContentNode;
/** The note as a sync brings it: its row and its anchors. */
const arrive = (old: string) => act(() => {
  const markdown = holdAnchored("s1", old);
  setData((d) => ({ ...d, nodes: [row(markdown)] }));
});
const open = async (kind: "block" | "heading" | "note", onOpenSource = vi.fn(), old = OLD, heading = "Goals") => {
  const embed = { node: row(anchored(old).markdown), kind, blockId: kind === "block" ? "k" : null, heading: kind === "heading" ? heading : null, label: "Source" };
  render(<EmbedEditSheet embed={embed as never} hostNodeId="host" canEdit onOpenSource={onOpenSource} onClose={() => {}} />);
  return await screen.findByLabelText("Source text") as HTMLTextAreaElement;
};
const type = async (box: HTMLTextAreaElement, value: string) => {
  fireEvent.change(box, { target: { value } });
  await act(async () => { fireEvent.blur(box); });
};
const plain = (old: string) => anchored(old).markdown;

beforeEach(() => { resetAppState(); resetDrawingCache(); saveNoteBody.mockClear(); waiting = 0; void arrive(OLD); });
afterEach(() => { vi.restoreAllMocks(); });

describe("an embed sheet whose note changes elsewhere", () => {
  it.each([
    ["block", "Same.\n\nMiddle.\n\nRewritten. ^k\n\n## Goals\n\nRead one.", "Rewritten."],
    ["heading", "Same.\n\nMiddle.\n\nSame. ^k\n\n## Goals\n\nRead three.", "## Goals\n\nRead three."],
    ["note", "Added.\n\nSame. ^k", "Added.\n\nSame."],
  ] as const)("%s embed: shows the new words, and typing builds on them", async (kind, next, shown) => {
    const box = await open(kind);
    await arrive(next);
    await waitFor(() => expect(box.value).toBe(shown));
    await type(box, `${shown} Typed.`);
    await waitFor(() => expect(saveNoteBody).toHaveBeenCalledTimes(1));
    const [, whole, base] = saveNoteBody.mock.calls[0];
    expect(base).toBe(plain(next));
    expect(whole).toBe(plain(next).replace(shown, `${shown} Typed.`));
  });

  it("follows its section after the box itself renamed the heading", async () => {
    saveNoteBody.mockImplementationOnce(async (...args: unknown[]) => { setData((d) => ({ ...d, nodes: [row(args[1] as string)] })); });
    const box = await open("heading");
    await type(box, "## Aims\n\nRead one.");
    await act(async () => { setData((d) => ({ ...d, nodes: [row(d.nodes[0]!.markdown.replace("Read one.", "Read two."))] })); });
    await waitFor(() => expect(box.value).toBe("## Aims\n\nRead two."));
  });

  it("typed before the change arrived: the input stays and is saved against the text it was typed onto", async () => {
    const box = await open("block");
    fireEvent.change(box, { target: { value: "Same. Typed." } });
    await arrive(OLD.replace("Same. ^k", "Rewritten. ^k"));
    expect(box.value).toBe("Same. Typed.");
    await act(async () => { fireEvent.blur(box); });
    expect(saveNoteBody.mock.calls[0][2]).toBe(plain(OLD));
  });

  it("the part deleted elsewhere keeps the box, and typing brings it back (an edit beats a delete)", async () => {
    const box = await open("block");
    await arrive("Same.\n\nMiddle.");
    expect(box.value).toBe("Same.");
    await type(box, "Same. Typed.");
    expect(saveNoteBody.mock.calls[0][2]).toBe(plain(OLD));
  });

  it("the anchor jumped to a twin paragraph while its own was rewritten: the box stays put, so the server asks", async () => {
    const box = await open("block");
    await arrive("Same. ^k\n\nMiddle.\n\nRewritten.\n\n## Goals\n\nRead one.");
    await type(box, "Same. Typed.");
    const [, whole, base] = saveNoteBody.mock.calls[0];
    expect(base).toBe(plain(OLD));
    expect(whole).toBe(plain(OLD).replace("Same.\n\n## Goals", "Same. Typed.\n\n## Goals"));
  });

  it("keeps a typed trailing line after its own save", async () => {
    saveNoteBody.mockImplementationOnce(async (...args: unknown[]) => { setData((d) => ({ ...d, nodes: [row(args[1] as string)] })); });
    const box = await open("note");
    await type(box, `${box.value} More.\n`);
    await waitFor(() => expect(saveNoteBody).toHaveBeenCalled());
    expect(box.value.endsWith("Read one. More.\n")).toBe(true);
  });

  it("says when the source note has lines waiting for a decision, and opens it there", async () => {
    waiting = 1;
    const onOpenSource = vi.fn();
    await open("block", onOpenSource);
    fireEvent.click(screen.getByRole("button", { name: "1 thing waits for your decision" }));
    await waitFor(() => expect(onOpenSource).toHaveBeenCalledWith("s1", "Source"));
    expect(requestOpenAt).toHaveBeenCalledWith("s1");
  });
});

/** The next save lands: the note is what was sent, its anchor measured again (`legacy` is that text with the `^k`). */
const lands = (legacy?: string) => saveNoteBody.mockImplementationOnce(async (...args: unknown[]) => {
  if (legacy) await arrive(legacy);
  else await act(async () => { setData((d) => ({ ...d, nodes: [row(args[1] as string)] })); });
});

describe("where the caret and the box stay when the note changes elsewhere", () => {
  const SECTION = "## Goals\n\n一二三\n\n四五六";
  it.each([
    ["a line after the caret", SECTION.replace("四五六", "四五六改"), "一二", ""],
    ["a line before the caret", SECTION.replace("一二三", "零一二三"), "四五", ""],
    ["a selection, with lines added above and below it", "## Goals\n\n前言\n\n一二三\n\n四五六\n\n後記", "", "一二"],
  ] as const)("%s: the caret stays beside the same words", async (_name, next, beside, selected) => {
    await arrive(SECTION);
    const box = await open("heading", vi.fn(), SECTION);
    const start = beside ? SECTION.indexOf(beside) + beside.length : SECTION.indexOf(selected);
    box.setSelectionRange(start, start + selected.length);
    await arrive(next);
    await waitFor(() => expect(box.value).toBe(next));
    expect(box.value.slice(0, box.selectionStart).endsWith(beside || "\n")).toBe(true);
    expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe(selected);
  });

  it("does not swap the text while an input method is composing, and does once it is done", async () => {
    const box = await open("block");
    fireEvent.compositionStart(box);
    await arrive(OLD.replace("Same. ^k", "Rewritten. ^k"));
    expect(box.value).toBe("Same.");
    fireEvent.compositionEnd(box);
    await waitFor(() => expect(box.value).toBe("Rewritten."));
  });

  it("keeps a second paragraph typed in a block box when another part of the note changes", async () => {
    const old = "第一段。 ^k\n\n結尾";
    await arrive(old);
    const box = await open("block", vi.fn(), old);
    lands("第一段。 ^k\n\n第二段\n\n結尾");
    await type(box, "第一段。\n\n第二段");
    await arrive("第一段。 ^k\n\n第二段\n\n結尾改");
    expect(box.value).toBe("第一段。\n\n第二段");
  });

  it("stays put when both typed paragraphs are there and one was rewritten elsewhere, never shrinking to the first", async () => {
    const old = "第一段。 ^k\n\n結尾";
    await arrive(old);
    const box = await open("block", vi.fn(), old);
    lands("第一段。 ^k\n\n第二段\n\n結尾");
    await type(box, "第一段。\n\n第二段");
    await arrive("第一段。 ^k\n\n第二段改\n\n結尾");
    expect(box.value).toBe("第一段。\n\n第二段");
  });

  it("does not jump to another section after the box renamed its heading to a name already used above", async () => {
    const old = "## 作業\n\n甲班\n\n## 目標\n\n乙班\n\n## 其他\n\n尾";
    await arrive(old);
    const box = await open("heading", vi.fn(), old, "目標");
    lands();
    await type(box, "## 作業\n\n乙班");
    await arrive(old.replace("## 目標", "## 作業").replace("尾", "尾改"));
    expect(box.value).toBe("## 作業\n\n乙班");
    await arrive(old.replace("## 目標", "## 作業").replace("乙班", "乙班改").replace("尾", "尾改"));
    await waitFor(() => expect(box.value).toBe("## 作業\n\n乙班改"));
  });

  it("takes in a paragraph added elsewhere at the end of its section, also under a sibling heading typed in the box", async () => {
    await arrive(SECTION);
    const box = await open("heading", vi.fn(), SECTION);
    lands();
    await type(box, `${SECTION}\n\n## New\n\nmine`);
    await arrive(`${SECTION}\n\n## New\n\nmine\n\ntheirs`);
    await waitFor(() => expect(box.value).toBe(`${SECTION}\n\n## New\n\nmine\n\ntheirs`));
  });
});
