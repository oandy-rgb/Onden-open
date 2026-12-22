// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import OverviewEditor from "../components/OverviewEditor";
import { apiFetch, type ContentNode } from "../lib/api";
import { insertIntoNoteEditor } from "../lib/editorInsert";
import { FIND_IN_NOTE_EVENT } from "../lib/findInNote";
import { PaneCommandsActive } from "../lib/paneCommands";

// Two real editors side by side. Only the side in use answers a command that names no side ("put into the
// note", find in note, fold all); a side that is reading the note has no caret and takes no text.

vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), apiFetch: vi.fn(async () => new Response("[]", { status: 200 })) }));

const node = (id: string): ContentNode => ({ id, title: id, slug: id, markdown: "", node_type: "content", source_type: "manual" });

function Side({ id, side, inUse, initial = "edit" }: { id: string; side: "left" | "right"; inUse: boolean; initial?: "edit" | "preview" }) {
  const [view, setView] = useState<"edit" | "preview">(initial);
  const [draft, setDraft] = useState(`${side} text`);
  const n = node(id);
  return (
    <PaneCommandsActive.Provider value={inUse}>
      <section data-testid={side}>
        <output data-testid={`${side}-view`}>{view}</output>
        <OverviewEditor node={n} titleDraft={id} onTitleChange={() => {}} draft={draft} onDraftChange={setDraft}
          view={view} setView={setView} saveStatus="saved" onSave={() => {}} online nodes={[n]} secondary={side === "right"}
          onOpenWikilink={() => {}} onCreateFirst={() => {}} onSelectNode={() => {}} />
      </section>
    </PaneCommandsActive.Provider>
  );
}

const text = (side: string) => screen.getByTestId(side).querySelector(".cm-content")?.textContent ?? null;
async function editorsReady(...sides: string[]) {
  for (const side of sides) await waitFor(() => expect(text(side)).not.toBeNull(), { timeout: 10_000 });
}

afterEach(() => { cleanup(); vi.mocked(apiFetch).mockClear(); });

describe("put into the note with two editors", () => {
  it("goes to the editor of the side in use, not the other", { timeout: 20_000 }, async () => {
    render(<><Side id="a" side="left" inUse={false} /><Side id="b" side="right" inUse /></>);
    await editorsReady("left", "right");
    act(() => { expect(insertIntoNoteEditor("b", " [added]")).toBe(true); });
    await waitFor(() => expect(text("right")).toContain("[added]"));
    expect(text("left")).not.toContain("[added]");
  });

  it("inserts into the left editor when the right side in use is reading the same note", { timeout: 20_000 }, async () => {
    render(<><Side id="a" side="left" inUse={false} /><Side id="a" side="right" inUse initial="preview" /></>);
    await editorsReady("left");
    act(() => { expect(insertIntoNoteEditor("a", " [added]")).toBe(true); });
    await waitFor(() => expect(text("left")).toContain("[added]"));
  });
});

describe("find in note with two editors", () => {
  // 「在本篇找字」 (Ctrl+F, ⋯) is a window event; with the same note on both sides only the side in use answers it.
  it("reaches only the side in use", { timeout: 20_000 }, async () => {
    const panes = (rightInUse: boolean) => <><Side id="a" side="left" inUse={!rightInUse} initial="preview" /><Side id="a" side="right" inUse={rightInUse} initial="preview" /></>;
    const view = render(panes(false));
    act(() => { window.dispatchEvent(new Event(FIND_IN_NOTE_EVENT)); });
    expect(screen.getByTestId("left-view").textContent).toBe("edit");
    expect(screen.getByTestId("right-view").textContent).toBe("preview");
    view.rerender(panes(true));
    act(() => { window.dispatchEvent(new Event(FIND_IN_NOTE_EVENT)); });
    expect(screen.getByTestId("right-view").textContent).toBe("edit");
  });
});
