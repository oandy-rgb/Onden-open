import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import HandwritingPane from "../modules/handwriting/HandwritingPane";
import { apiFetch, type ContentNode } from "../lib/api";

// A PDF dropped on a note's 「手寫」 tab becomes pages after its last page (lib/fileIntake "into-pages", lib/pdf addPdfsToNotePages):
// the surface is closed while the pages are added, and the tab reads its pages again after. A tab that cannot take it says so.

vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), apiFetch: vi.fn() }));
const added = vi.hoisted(() => ({ calls: [] as Array<{ file: string; list: unknown; listValue: unknown; after: unknown; pages: unknown }> }));
vi.mock("../lib/pdf", () => ({
  addPdfsToNotePages: vi.fn(async (choices: Array<{ file: File; pages: unknown }>, args: { list: unknown; listValue: unknown; after: unknown }) => {
    for (const choice of choices) added.calls.push({ file: choice.file.name, list: args.list, listValue: args.listValue, after: args.after, pages: choice.pages });
    return JSON.stringify({ version: 1, runs: [{ id: "r9", kind: "pdf", file: "/api/media/x.pdf", from: 1, to: null }] });
  }),
}));
const toasts = vi.hoisted(() => ({ messages: [] as string[], online: true }));
vi.mock("../lib/appStore", async (original) => ({
  ...await original<typeof import("../lib/appStore")>(),
  addToast: (message: string) => { toasts.messages.push(message); },
  useOnline: () => toasts.online,
}));
vi.mock("../components/InkNodeView", () => ({ default: () => <div>surface</div> }));
vi.mock("../modules/handwriting/NotePagesBook", () => ({ default: () => <div data-listed>surface</div> }));

const node: ContentNode = { id: "n1", title: "Lecture", slug: "lecture", markdown: "", node_type: "content", source_type: "manual" };
const stroked = { version: 1, strokes: [{ id: "s1", points: [[0, 0]], color: "#000", size: 2, toolId: "pen" }], erased: {}, page: { width: 1000 } };
const listed = JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: "/api/media/a.pdf", from: 1, to: null }] });

function pane(attrs: Array<{ key: string; value: string }>, canEdit = true) {
  vi.mocked(apiFetch).mockImplementation(async (path) => new Response(JSON.stringify(String(path).startsWith(`/api/nodes/${node.id}/attributes?`) ? attrs : []), { status: 200 }));
  return render(<HandwritingPane node={node} canEdit={canEdit} onOpenNode={() => {}} />);
}
async function drop(files: File[]) {
  const target = (await screen.findByText("surface", {}, { timeout: 10_000 })).closest(".handwriting-pane")!;
  await act(async () => { fireEvent.drop(target, { dataTransfer: { files, items: files.map(() => ({ kind: "file" })) } }); });
}
const pdf = (name = "paper.pdf") => new File(["%PDF"], name, { type: "application/pdf" });

afterEach(() => { added.calls = []; toasts.messages = []; toasts.online = true; });

describe("a PDF dropped on the 手寫 tab", () => {
  it("is added after the last page of a note whose pages are listed, from the list it has", async () => {
    pane([{ key: "note_pages", value: listed }]);
    await drop([pdf()]);
    await waitFor(() => expect(added.calls).toHaveLength(1));
    expect(added.calls[0]).toMatchObject({ file: "paper.pdf", listValue: listed, list: { runs: [{ id: "r1" }] }, after: "end", pages: "all" });
    // The tab reads its pages again once the PDF is added.
    await screen.findByText("surface", {}, { timeout: 10_000 });
  });

  it("an empty tab (no strokes, no list) takes it and gets its first list", async () => {
    pane([]);
    await drop([pdf()]);
    await waitFor(() => expect(added.calls).toHaveLength(1));
    expect(added.calls[0]).toMatchObject({ list: null, listValue: null });
  });

  it("importing the first PDF on one side reopens both sides with the new page list", async () => {
    const attrs: Array<{ key: string; value: string }> = [];
    const left = pane(attrs);
    pane(attrs);
    await waitFor(() => expect(screen.getAllByText("surface")).toHaveLength(2));
    expect(document.querySelectorAll("[data-listed]")).toHaveLength(0);
    attrs.push({ key: "note_pages", value: listed });
    fireEvent.drop(left.container.querySelector(".handwriting-pane")!, { dataTransfer: { files: [pdf()] } });
    await waitFor(() => expect(document.querySelectorAll("[data-listed]")).toHaveLength(2));
    expect(added.calls).toHaveLength(1);
    expect(added.calls[0]?.list).toBeNull();
  });

  it("negative controls: pages of its own and no list, offline, read-only, a file that is not a PDF — nothing is added", async () => {
    const first = pane([{ key: "note_ink", value: JSON.stringify(stroked) }]);
    await drop([pdf()]);
    expect(toasts.messages.at(-1)).toContain("cannot be added to it yet");
    first.unmount();

    toasts.online = false;
    const offline = pane([{ key: "note_pages", value: listed }]);
    await drop([pdf()]);
    expect(toasts.messages.at(-1)).toContain("offline");
    offline.unmount();
    toasts.online = true;

    const reader = pane([{ key: "note_pages", value: listed }], false);
    await drop([pdf()]);
    reader.unmount();

    pane([{ key: "note_pages", value: listed }]);
    await drop([new File(["x"], "photo.png", { type: "image/png" })]);
    expect(added.calls).toEqual([]);
  });
});
