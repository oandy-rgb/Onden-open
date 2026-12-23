// @vitest-environment jsdom
// Renaming a note breaks the `[[old name]]` links others wrote: the offer to keep the old name as an alias.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ api: vi.fn(), hydrate: vi.fn(), flush: vi.fn(async () => true) }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: mocks.api }));
vi.mock("../lib/localDb", () => ({
  applySync: vi.fn(async delta => delta), upsertNode: vi.fn(), removeNode: vi.fn(), upsertAttribute: vi.fn(), removeAttribute: vi.fn(async () => {}),
  getNodeAttributeRecord: vi.fn(async () => null),
  addPendingWrite: vi.fn(), getPendingWrites: vi.fn(async () => []), clearPendingWrite: vi.fn(async () => {}),
  storeRejectedWrite: vi.fn(async (request, rejection) => ({ ...request, id: 301, attempts: 0, rejection })),
}));
vi.mock("../lib/data/sync", () => ({ dataSync: { hydrateNode: mocks.hydrate } }));

// Loaded ahead, as in the app: the offer's code is otherwise read on the first rename.
import "../lib/data";
import "../lib/data/renameOffer";
import type { ContentNode, NodeEdge } from "../lib/api";
import { addPendingWrite, getPendingWrites, clearPendingWrite } from "../lib/localDb";
import { memoryQueue } from "./helpers/memoryQueue";
import { makeNodeMutations } from "../lib/data/nodeMutations";
import type { DataCtx } from "../lib/data/types";
import { forgetWatermark } from "../lib/data/writePositions";
import { setPending } from "../lib/data/syncStatus";
import { setLocalePref } from "../lib/i18n";
import { dismissToast, getAppState } from "../lib/appStore";
import { ownerData } from "./ownerData";
import { drafts } from "../lib/data/drafts";
import { nodeMutations } from "../lib/data";
import { useTitleRename } from "../hooks/useTitleRename";

const note = (id: string, title: string, markdown = "", more: Partial<ContentNode> = {}): ContentNode =>
  ({ id, title, markdown, slug: title.toLowerCase().replace(/\s+/g, "-"), source_type: "manual", node_type: "content", space_id: "s1", ...more });
const link = (from: string, to: string): NodeEdge =>
  ({ id: `${from}-${to}`, source_node_id: from, target_node_id: to, edge_type: "knowledge_link", status: "active", origin: "wikilink" }) as NodeEdge;

function harness(nodes: ContentNode[], { online = true, edges = [] as NodeEdge[], spaces = undefined as unknown } = {}) {
  let state = { ...ownerData, nodes, edges, ...(spaces ? { actor_is_owner: false } : {}) };
  const ctx: DataCtx = {
    get data() { return state; }, online,
    setData: (update) => { state = typeof update === "function" ? update(state) : update; },
    addToast: vi.fn(), scheduleUserFolderSync: vi.fn(), refresh: vi.fn(async () => {}),
  };
  const get = (id: string) => state.nodes.find((n) => n.id === id)!;
  return { ctx, actions: makeNodeMutations(ctx), get, set: ctx.setData };
}
const offer = () => getAppState().toasts.find((toast) => toast.id === "rename-links:t");
const aliasWrites = () => mocks.api.mock.calls.filter(([path]) => String(path).endsWith("/attributes/aliases"));
const settle = () => new Promise((done) => setTimeout(done, 20));
async function rename(h: ReturnType<typeof harness>, title: string) {
  await h.actions.renameNode("t", title);
  await settle();
}
async function press() {
  offer()!.action!.onClick();
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  getAppState().toasts.forEach((toast) => dismissToast(toast.id));
  mocks.api.mockReset().mockImplementation(async (path: string, init: { body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    return path.includes("/attributes/") ? { key: "aliases", value: body.value, value_type: "text" } : { id: path.split("/").pop(), ...body };
  });
  vi.mocked(addPendingWrite).mockReset();
  memoryQueue({ addPendingWrite, getPendingWrites, clearPendingWrite });
  forgetWatermark();
  setPending(0);
  setLocalePref("en");
});

describe("rename offers to keep the old name as an alias", () => {
  const trio = () => [note("t", "Alpha"), note("a", "One", "see [[Alpha]] and [[alpha|that]]"), note("b", "Two", "[[Alpha#Part]]"), note("c", "Three", "no link")];

  it("counts the notes, writes nothing until pressed, then adds the old name", async () => {
    const h = harness(trio());
    await rename(h, "Beta");
    expect(offer()).toMatchObject({ message: "2 notes link to “Beta” as [[Alpha]]", duration: 0, action: { label: "Add old name as alias" } });
    expect(aliasWrites()).toHaveLength(0);
    await press();
    expect(JSON.parse(aliasWrites()[0]![1].body).value).toBe('["Alpha"]');
    expect(h.get("t").attrs?.aliases).toBe('["Alpha"]');
    expect(offer()).toBeUndefined();
    // the other notes' text is untouched
    expect(h.get("a").markdown).toBe("see [[Alpha]] and [[alpha|that]]");
    expect(mocks.api.mock.calls.filter(([path]) => /nodes\/(a|b)/.test(String(path)))).toHaveLength(0);
  });

  it("keeps the aliases the note already has", async () => {
    const h = harness([note("t", "Alpha", "", { attrs: { aliases: "Ay" } }), note("a", "One", "[[Alpha]]")]);
    await rename(h, "Beta");
    await press();
    expect(h.get("t").attrs?.aliases).toBe('["Ay","Alpha"]');
  });

  it.each([
    ["nobody links", [note("t", "Alpha")], "Beta"],
    ["the old name is already an alias", [note("t", "Alpha", "", { attrs: { aliases: '["alpha"]' } }), note("a", "One", "[[Alpha]]")], "Beta"],
    ["only the letter case changed", [note("t", "Alpha"), note("a", "One", "[[Alpha]]")], "ALPHA"],
    ["only the spacing changed and the slug still resolves", [note("t", "Alpha Beta"), note("a", "One", "[[Alpha Beta]]")], "Alpha  Beta"],
    ["another note already has the old name", [note("t", "Alpha"), note("o", "Alpha"), note("a", "One", "[[Alpha]]")], "Beta"],
    ["the old name is a placeholder", [note("t", "Untitled"), note("a", "One", "[[Untitled]]")], "Beta"],
    ["the link is from another space, where it never reached", [note("t", "Alpha"), note("a", "One", "[[Alpha]]", { space_id: "s2" })], "Beta"],
  ])("no offer when %s", async (_why, nodes, next) => {
    const h = harness(nodes);
    await rename(h, next);
    expect(offer()).toBeUndefined();
    expect(aliasWrites()).toHaveLength(0);
  });

  it("renamed twice before pressing: both old names that are linked, one notice", async () => {
    const h = harness([note("t", "Alpha"), note("a", "One", "[[Alpha]]")]);
    await rename(h, "Beta");
    h.set((s) => ({ ...s, nodes: [...s.nodes, note("b", "Two", "[[Beta]]")] }));
    await rename(h, "Gamma");
    expect(offer()!.message).toBe("2 notes link to “Gamma” as [[Alpha]] [[Beta]]");
    expect(getAppState().toasts.filter((toast) => toast.action)).toHaveLength(1);
    await press();
    expect(h.get("t").attrs?.aliases).toBe('["Alpha","Beta"]');
  });

  it("renamed back before pressing: the offer goes away", async () => {
    const h = harness(trio());
    await rename(h, "Beta");
    await rename(h, "Alpha");
    expect(offer()).toBeUndefined();
    expect(aliasWrites()).toHaveLength(0);
  });

  it("renamed back after pressing: the added alias stays", async () => {
    const h = harness(trio());
    await rename(h, "Beta");
    await press();
    await rename(h, "Alpha");
    expect(h.get("t").attrs?.aliases).toBe('["Alpha"]');
    expect(aliasWrites()).toHaveLength(1);
  });

  it("an alias the note already had survives a rename to it and back", async () => {
    const h = harness([note("t", "Foo", "", { attrs: { aliases: '["Bar"]' } }), note("a", "One", "[[Bar]]")]);
    await rename(h, "Bar");
    expect(h.get("t").attrs?.aliases).toBe('["Bar"]');
    await rename(h, "Foo");
    expect(h.get("t").attrs?.aliases).toBe('["Bar"]');
    expect(aliasWrites()).toHaveLength(0);
  });

  it("closing the notice forgets that offer", async () => {
    const h = harness([note("t", "Alpha"), note("a", "One", "[[Alpha]]")]);
    await rename(h, "Beta");
    act(() => { offer()!.onDismiss!(); dismissToast("rename-links:t"); });
    h.set((s) => ({ ...s, nodes: [...s.nodes, note("b", "Two", "[[Beta]]")] }));
    await rename(h, "Gamma");
    expect(offer()!.message).toBe("1 note links to “Gamma” as [[Beta]]");
  });

  it("offline: the queued rename offers, and the press queues the alias", async () => {
    mocks.api.mockRejectedValue(new TypeError("offline"));
    const h = harness(trio(), { online: false });
    await rename(h, "Beta");
    expect(offer()!.message).toBe("2 notes link to “Beta” as [[Alpha]]");
    await press();
    expect(h.get("t").attrs?.aliases).toBe('["Alpha"]');
    expect(getAppState().toasts.map((toast) => toast.message)).toContain("Alias saved locally");
  });

  it("another device added the alias before the press: nothing is written", async () => {
    const h = harness(trio());
    await rename(h, "Beta");
    h.set((s) => ({ ...s, nodes: s.nodes.map((n) => n.id === "t" ? { ...n, attrs: { aliases: '["Alpha"]' } } : n) }));
    await press();
    expect(aliasWrites()).toHaveLength(0);
  });

  it("no offer for a note the person may not change", async () => {
    const h = harness(trio(), { spaces: true });
    const spaces = await import("../lib/spaces");
    vi.spyOn(spaces, "loadedSpaces").mockReturnValue([{ id: "s1", kind: "shared", permission: "view", capabilities: {} }] as never);
    await rename(h, "Beta");
    expect(offer()).toBeUndefined();
  });

  it("a linking note whose text is not loaded yet is read first", async () => {
    const h = harness([note("t", "Alpha"), note("a", "One", "", { body_len: 9 })], { edges: [link("a", "t")] });
    mocks.hydrate.mockImplementation(async () => { h.set((s) => ({ ...s, nodes: s.nodes.map((n) => n.id === "a" ? { ...n, markdown: "[[Alpha]]" } : n) })); });
    await rename(h, "Beta");
    expect(offer()!.message).toBe("1 note links to “Beta” as [[Alpha]]");
  });

  it("the title field offers once, when the person leaves it, not while typing", async () => {
    const h = harness(trio());
    vi.spyOn(nodeMutations, "typedRenameStarts").mockImplementation((id) => h.actions.typedRenameStarts(id));
    vi.spyOn(drafts, "flush").mockImplementation(mocks.flush);
    const { result, unmount } = renderHook(() => useTitleRename("t"));
    const type = (title: string) => {
      result.current.typed();
      h.set((s) => ({ ...s, nodes: s.nodes.map((n) => n.id === "t" ? { ...n, title } : n) }));
    };
    type("Alph");
    type("Bet");
    type("Beta");
    await settle();
    expect(offer()).toBeUndefined();
    await act(async () => { result.current.settled(); await settle(); });
    expect(offer()!.message).toBe("2 notes link to “Beta” as [[Alpha]]");
    // leaving the note without leaving the field settles it too
    type("Gamma");
    dismissToast("rename-links:t");
    unmount();
    await settle();
    expect(offer()!.message).toBe("2 notes link to “Gamma” as [[Alpha]]");
  });

  it("speaks Traditional Chinese", async () => {
    setLocalePref("zh-TW");
    const h = harness(trio());
    await rename(h, "Beta");
    expect(offer()!.message).toBe("2 篇筆記用 [[Alpha]] 連到「Beta」");
    expect(offer()!.action!.label).toBe("把舊名加成別名");
  });
});
