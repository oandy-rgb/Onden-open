// A part that usually draws nothing (the heading outline, a suggestion, a home line) is left out when its file did not
// arrive: where it would have been mounted nothing is added, so the text below does not move.
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ReactElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MissingPartsInPlace } from "../components/MissingPart";
import OverviewEditor from "../components/OverviewEditor";
import { reviewModule } from "../modules/review";
import { rssModule } from "../modules/rss";
import { skillsModule } from "../modules/skills";
import type { ContentNode } from "../lib/api";
import { resetAppState, useAppSelector } from "../lib/appStore";
import { markWorkspaceShown, resetChunkReloadForTests } from "../lib/lazyWithReload";
import { NOTE_SPLIT_SUGGEST_CHARS } from "@onden/markdown/contract";

const lost = vi.hoisted(() => () => new TypeError("Failed to fetch dynamically imported module: https://x/_astro/Part.abc123.js"));
vi.mock("../components/NoteEdgeOutline", () => ({ get default(): never { throw lost(); } }));
vi.mock("../components/NoteSplitHint", () => ({ get default(): never { throw lost(); } }));
vi.mock("../modules/review/ReviewHomeSection", () => ({ get default(): never { throw lost(); } }));
vi.mock("../modules/rss/RssHomeSection", () => ({ get default(): never { throw lost(); } }));
vi.mock("../modules/skills/SkillHandoffAction", () => ({ get default(): never { throw lost(); } }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), apiFetch: vi.fn(async () => new Response("[]", { status: 200 })) }));

// jsdom has no layout; the body editor's measure pass needs these on Range.
const emptyRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= emptyRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const TITLE = "This part can't be opened right now";
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); });
function Toasts() {
  const toasts = useAppSelector((s) => s.toasts);
  return <ul>{toasts.map((toast) => <li key={toast.id} data-testid="toast">{toast.message}</li>)}</ul>;
}

beforeEach(() => {
  resetChunkReloadForTests();
  resetAppState();
  sessionStorage.clear();
  markWorkspaceShown();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async () => new Response("export {}", { status: 200, headers: { "content-type": "text/javascript" } })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function inWorkspace(ui: ReactElement) {
  const view = render(<><div data-testid="page"><MissingPartsInPlace>{ui}</MissingPartsInPlace></div><Toasts /></>);
  await settle();
  expect(screen.queryByText(TITLE)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByTestId("toast")).toBeNull();
  return view;
}

const note = (markdown: string): ContentNode => ({ id: "n1", title: "One line", slug: "o", markdown, node_type: "content", source_type: "manual" });
const editor = (markdown: string) => (
  <OverviewEditor node={note(markdown)} titleDraft="One line" onTitleChange={() => {}} draft={markdown} onDraftChange={() => {}}
    view="edit" setView={() => {}} saveStatus="saved" onSave={() => {}} online nodes={[note(markdown)]}
    onOpenWikilink={() => {}} onCreateFirst={() => {}} onSelectNode={() => {}} />
);

describe("a part that usually draws nothing, whose file did not arrive", () => {
  it("the heading outline: nothing is added to the note", async () => {
    await inWorkspace(editor("just one line"));
  });

  it("the suggestion to split a large note: nothing is added to the note", async () => {
    await inWorkspace(editor("a".repeat(NOTE_SPLIT_SUGGEST_CHARS)));
  });

  it("the home lines of review and reading: nothing on the home page", async () => {
    const Review = reviewModule.HomeSection!;
    const Rss = rssModule.HomeSection!;
    const home = { open: () => {}, homeNodeId: "n1", nodes: [], tags: [], onOpenNode: () => {} };
    await inWorkspace(<><Review {...home} /><Rss {...home} /></>);
    expect(screen.getByTestId("page").innerHTML).toBe("");
  });

  it("the skill buttons of a note's header: nothing in the header", async () => {
    const Action = skillsModule.noteHeaderAction!;
    await inWorkspace(<Action node={note("x")} readOnly={false} />);
    expect(screen.getByTestId("page").innerHTML).toBe("");
  });
});
