// @vitest-environment jsdom
// 「被引用」清單裡點目前這則筆記自己：當下就捲到那條連結，不留「開筆記後要找的字」到下一次打字才用掉。
// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { useState } from "react";
import type { ContentNode } from "../lib/api";

const markdown = "cited paragraph\n\nmiddle\n\n[[Orchard/cited]]\n";
const row = { block_ref: "c1", source_id: "n", source_title: "Orchard", uses: 1, link: "Orchard/cited" };
const rows = [row];

vi.mock("../hooks/useBlockCitations", () => ({ useBlockCitations: () => rows }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), apiFetch: vi.fn(async () => new Response("[]", { status: 200 })) }));

const { default: OverviewEditor } = await import("../components/OverviewEditor");
const { replaceAllAnchors } = await import("../lib/blockAnchorStore");
const { hasPendingFind } = await import("../lib/findInNote");

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const note: ContentNode = { id: "n", title: "Orchard", slug: "orchard", markdown, node_type: "content", source_type: "manual" };

function Host({ start }: { start: "edit" | "preview" }) {
  const [view, setView] = useState<"edit" | "preview">(start);
  const [draft, setDraft] = useState(markdown);
  return <OverviewEditor node={note} titleDraft={note.title} onTitleChange={() => {}} draft={draft} onDraftChange={setDraft}
    view={view} setView={setView} saveStatus="saved" onSave={() => {}} online nodes={[note]}
    onOpenWikilink={() => {}} onCreateFirst={() => {}} onSelectNode={() => {}} />;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); replaceAllAnchors([]); });

const linkAt = markdown.indexOf(row.link);
const aimed = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter((call) => call[0] === linkAt).length;

async function pickOwnRow(container: HTMLElement) {
  const number = await waitFor(() => {
    const found = container.querySelector<HTMLElement>(".cm-block-cited, [data-cited]");
    expect(found).not.toBeNull();
    return found!;
  });
  fireEvent.click(number);
  const item = await waitFor(() => {
    const found = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.includes("Orchard"));
    expect(found).toBeDefined();
    return found!;
  });
  fireEvent.click(item);
}

describe("picking this note itself in the citing-notes list", () => {
  it("scrolls to the link at once, and typing afterwards does not jump there", async () => {
    replaceAllAnchors([{ anchor_id: "c1", note_id: "n", from: 0, to: 15, status: "valid", candidate_from: null, candidate_to: null, quote: "cited paragraph" }]);
    const scroll = vi.spyOn(EditorView, "scrollIntoView");
    const { container } = render(<Host start="edit" />);
    await pickOwnRow(container);
    expect(aimed(scroll)).toBeGreaterThan(0);
    expect(hasPendingFind("n")).toBe(false);

    // the jump's re-aiming is over (later than its own time limit on a busy machine)
    for (let before = -1; before !== scroll.mock.calls.length;) {
      before = scroll.mock.calls.length;
      await act(async () => { await new Promise((done) => setTimeout(done, 300)); });
    }
    scroll.mockClear();
    const view = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
    await act(async () => { view.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.type" }); });
    expect(aimed(scroll) + scroll.mock.calls.filter((call) => call[0] === linkAt + 1).length).toBe(0);
  });
});

describe("picking this note's own row from the reading view", () => {
  it("shows the link in the editor, with no words left waiting", async () => {
    replaceAllAnchors([{ anchor_id: "c1", note_id: "n", from: 0, to: 15, status: "valid", candidate_from: null, candidate_to: null, quote: "cited paragraph" }]);
    const scroll = vi.spyOn(EditorView, "scrollIntoView");
    const { container } = render(<Host start="preview" />);
    await pickOwnRow(container);
    await waitFor(() => expect(aimed(scroll)).toBeGreaterThan(0));
    expect(hasPendingFind("n")).toBe(false);
  });
});
