// A whole workspace with two notes side by side, in jsdom: the left note "a" and the right note "b".
import { expect, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import BuilderWorkspace from "../../components/BuilderWorkspace";
import { noWorkspaceData } from "../../lib/api";
import { resetAppState } from "../../lib/appStore";
// What the workspace loads when it first draws two panes. Loaded with this file: else the first test of a file pays for all of it
// inside its own five seconds (2 s on a fast machine, over 5 s on a busy one).
import "../../components/BoardController";
import "../../components/MarkdownEditor";
import "../../components/NodeInspector";
import "../../components/NoteMargin";
import "../../components/OverviewEditorHost";
import "../../components/splitView/SplitControls";
import "../../components/splitView/SplitPages";

// jsdom has no layout; CodeMirror's measure pass needs these on Range.
Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const note = (id: string, title: string) => ({ id, title, slug: id, markdown: `${title} body`, source_type: "manual", node_type: "content", hidden: false });
export const sideBySideData = { ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace, id: "w" }, nodes: [note("a", "Left"), note("b", "Right")] };

/** Call in beforeEach (the file also mocks "../lib/accountSession" itself). */
export function prepareSideBySide(url = "/?view=notes&node=a&lens=editor&right=note:b:content"): void {
  localStorage.clear();
  window.history.replaceState(null, "", url);
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("/api/bootstrap")) return new Response(JSON.stringify(sideBySideData), { status: 200, headers: { "Content-Type": "application/json" } });
    return Response.json([]);
  }) as unknown as typeof fetch;
  // A wide window: the side by side layout needs room for both panes.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1600, 900));
  resetAppState({ data: sideBySideData as never, online: true, selectedId: "a" });
}

export function endSideBySide(): void {
  vi.restoreAllMocks();
  resetAppState();
  window.history.replaceState(null, "", "/");
}

/** Renders the workspace and waits for both panes' title fields. */
export async function renderSideBySide() {
  const view = render(<BuilderWorkspace />);
  const title = (pane: string) => () => {
    const field = view.container.querySelector<HTMLTextAreaElement>(`${pane} .obsidian-title-input`);
    expect(field).not.toBeNull();
    return field!;
  };
  const left = await waitFor(title(".split-left"), { timeout: 5000 });
  const right = await waitFor(title(".split-pane"), { timeout: 5000 });
  return { view, left, right };
}
