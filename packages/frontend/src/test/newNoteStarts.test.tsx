// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
// A note starts one of three ways (lib/createKinds NOTE_STARTS: 文字 · 手寫 · 白板), and every door draws them from the one create
// list: the empty note pane offers exactly those starts and 上傳檔案 (components/NewNoteChoices), and what it asks for is what
// the ＋ menu asks for — the note kind's one `run` with the start. A handwritten note made either way is @onden/markdown's
// pagedNoteShape with one blank page: its pages and a 「手寫」 tab first, no `ink_data`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  upsertNode: vi.fn(async () => {}), removeNode: vi.fn(async () => {}), upsertAttribute: vi.fn(async () => {}),
  getPendingWrites: vi.fn(async () => []), addPendingWrite: vi.fn(async () => {}),
}));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), apiFetch: vi.fn(async () => new Response("[]", { status: 200 })) }));
import OverviewEditor from "../components/OverviewEditor";
import { createKindsFor } from "../lib/createKinds";
import { ALL_MODULES } from "../modules";
import { useNodeCreation, type CreateOptions } from "../hooks/useNodeCreation";
import { bindAccountStorage } from "../lib/accountStorage";
import { getAppState, resetAppState } from "../lib/appStore";
import type { Bootstrap, ContentNode } from "../lib/api";
import { ownerData } from "./ownerData";

const note: ContentNode = { id: "n1", title: "Note", slug: "note", markdown: "hello", node_type: "content", source_type: "manual" };

function emptyPane(nodes: ContentNode[], onCreateFirst: (kind: string, options?: CreateOptions) => unknown) {
  return render(<OverviewEditor node={null} titleDraft="" onTitleChange={() => {}} draft="" onDraftChange={() => {}}
    view="edit" setView={() => {}} saveStatus="saved" onSave={() => {}} online nodes={nodes}
    onOpenWikilink={() => {}} onCreateFirst={onCreateFirst} onSelectNode={() => {}} />);
}

/** The names the create list gives the empty state's buttons: each start of a kind that has starts, else the kind. */
const listedNames = () => createKindsFor(ALL_MODULES).filter((kind) => kind.inEmptyState)
  .flatMap((kind) => kind.starts?.length ? kind.starts.map((choice) => `${kind.label} · ${choice.label}`) : [kind.label]);

beforeEach(() => { bindAccountStorage("unit-test-account", ""); resetAppState({ data: { ...ownerData, nodes: [] }, online: true }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the empty note pane starts a note from the create list", () => {
  it.each([["no notes yet", [] as ContentNode[]], ["no note open", [note]]])("%s: 筆記：文字 · 手寫 · 白板 and 上傳檔案, exactly the list's, and no button of its own", async (_, nodes) => {
    emptyPane(nodes, () => {});
    expect(listedNames()).toEqual(["Note · Text", "Note · Handwriting", "Note · Canvas", "Upload a file"]);
    const pane = document.querySelector<HTMLElement>(".obsidian-empty")!;
    // The buttons load on use (components/NewNoteChoices is not in the boot JS).
    await within(pane).findByRole("button", { name: "Note · Text" });
    expect(within(pane).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim())).toEqual(listedNames());
    // The pane's old 「新筆記」 button only ever made a text note.
    expect(within(pane).queryByRole("button", { name: "New note" })).toBeNull();
  });

  it("each button asks for its kind and start", async () => {
    const onCreateFirst = vi.fn();
    emptyPane([], onCreateFirst);
    fireEvent.click(await screen.findByRole("button", { name: "Note · Handwriting" }));
    fireEvent.click(screen.getByRole("button", { name: "Note · Canvas" }));
    fireEvent.click(screen.getByRole("button", { name: "Note · Text" }));
    fireEvent.click(screen.getByRole("button", { name: "Upload a file" }));
    expect(onCreateFirst.mock.calls).toEqual([["note", { start: "handwriting" }], ["note", { start: "canvas" }], ["note", { start: "text" }], ["upload"]]);
  });
});

describe("a handwritten note is the same whichever door made it", () => {
  type Req = { url: string; method: string; body: Record<string, unknown> };
  let requests: Req[] = [];
  beforeEach(() => {
    requests = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
      const req = { url: String(url), method: init.method ?? "GET", body: typeof init.body === "string" ? JSON.parse(init.body) : {} };
      requests.push(req);
      return new Response(JSON.stringify(req.body), { status: 200 });
    }));
  });
  const params = () => ({
    data: { nodes: [] } as unknown as Bootstrap, createNodeRaw: vi.fn(async () => null), refresh: vi.fn(), draftTitle: "", setCreateOpen: vi.fn(),
    activeCanvas: null, addToActiveCanvas: vi.fn(), setSelectedId: vi.fn(), setMode: vi.fn(), openNote: vi.fn(), openNewTag: vi.fn(),
  });
  /** A created note's request with its minted ids taken out (each note mints its own page id). */
  const shapeOf = (req: Req) => {
    const attributes = (req.body.attributes as Array<{ key: string; value: string }>).map((a) => ({ key: a.key, runs: JSON.parse(a.value).runs.map((r: { kind: string }) => r.kind) }));
    return { title: req.body.title, markdown: req.body.markdown, attributes, views: req.body.views };
  };

  it("the empty pane's 手寫 and the ＋ menu's 手寫 send the same note: its pages, 「手寫」 first, 「內容」 hidden, no ink_data", async () => {
    const creation = useNodeCreation(params());
    // The empty pane: what NotesCenter does with its answer (the one create entry).
    let fromPane: Promise<string | null> = Promise.resolve(null);
    emptyPane([], (kind, options) => { fromPane = creation.create(kind, options); });
    fireEvent.click(await screen.findByRole("button", { name: "Note · Handwriting" }));
    await fromPane;
    // The ＋ menu (CreateSheet, 在裡面新增, the palette): the note kind with the 手寫 start.
    await creation.create("note", { start: "handwriting" });
    const posts = requests.filter((r) => r.method === "POST" && r.url.endsWith("/api/nodes"));
    expect(posts).toHaveLength(2);
    expect(shapeOf(posts[0]!)).toEqual(shapeOf(posts[1]!));
    expect(shapeOf(posts[0]!)).toEqual({
      title: "Handwritten note", markdown: "",
      attributes: [{ key: "note_pages", runs: ["blank"] }],
      views: [{ layout: "handwriting", name: "Handwriting", pin_order: 0 }, { layout: "content", name: "Content", pin_order: 1, layout_config: { hidden: true } }],
    });
    for (const n of getAppState().data.nodes) expect(n.attrs ?? {}).not.toHaveProperty("ink_data");
  });
});
