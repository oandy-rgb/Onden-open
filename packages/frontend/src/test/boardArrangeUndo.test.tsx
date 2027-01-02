// @vitest-environment jsdom
// 「整理」「排成樹」之後按復原：整理自己說要放到哪裡，復原紀錄不靠之後的畫面猜。
// 用真的白板（useBoardWorkspace ＋ KnowledgeWorkspace），只換掉寫入伺服器的那一層。
import "./helpers/offlineNetwork";
import { createRef } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ save: vi.fn(), views: [{ id: "tab", layout: "canvas", name: "Canvas", layout_config: {}, pin_order: 0 }] }));
vi.mock("@xyflow/react", async (original) => ({ ...await original<typeof import("@xyflow/react")>(), ReactFlow: () => <div /> }));
vi.mock("../components/CardNode", () => ({ CardNode: () => null }));
vi.mock("../components/SectionNode", () => ({ SectionNode: () => null }));
vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(), getPendingWrites: vi.fn(async () => []) }));
vi.mock("../lib/data", async (original) => {
  const real = await original<typeof import("../lib/data")>();
  return {
    ...real,
    reads: { ...real.reads, views: { ...real.reads.views, list: vi.fn(async () => ({ views: world.views })) } },
    canvasWriter: { ...real.canvasWriter, save: world.save, followList: vi.fn(), reconcileTagBoard: vi.fn() },
  };
});

import KnowledgeWorkspace from "../components/KnowledgeWorkspace";
import { useBoardWorkspace } from "../hooks/useBoardWorkspace";
import { useGraphViewState } from "../hooks/useGraphViewState";
import { PaneCommandsActive } from "../lib/paneCommands";
import { noWorkspaceData, type Canvas, type ContentNode } from "../lib/api";
import { bindAccountStorage } from "../lib/accountStorage";
import { getAppState, resetAppState, setAppState } from "../lib/appStore";
import { resetOwnerViews } from "../lib/ownerViews";
import { setLocalePref } from "../lib/i18n";

type Arrange = (kind: "tidy" | "tree") => void;
type Card = { nodeId: string; x: number; y: number };

const note = (id: string, parent: string | null = null): ContentNode =>
  ({ id, title: id, slug: id, markdown: "", node_type: "content", source_type: "manual", parent_id: parent, hidden: false, updated_at: "2026-10-29T10:00:00Z" }) as ContentNode;
const boardOf = (id: string, cards: Card[]) => ({ id, title: id, created_at: "", updated_at: "", data: { nodes: cards } }) as Canvas;
const start: Card[] = [{ nodeId: "a", x: 37, y: 911 }, { nodeId: "b", x: 503, y: 222 }, { nodeId: "c", x: 1244, y: 555 }];
const places = () => (getAppState().activeCanvas!.data.nodes as Card[]).map(({ nodeId, x, y }) => ({ nodeId, x, y }));
const showBoard = (cards: Card[], id = "r") => act(() => setAppState({ activeCanvas: boardOf(id, cards.map((c) => ({ ...c }))) }));

function Harness({ arrange }: { arrange: React.RefObject<Arrange | null> }) {
  const options = {
    ui: { mode: "notes", notesView: "canvas", setNotesView: vi.fn() },
    focus: { selectedNode: null, openBoardId: null, selectInWorkspace: vi.fn(), settleCardRemoval: vi.fn() },
    menus: { canvasNavStack: [], setCanvasNavStack: vi.fn(), setCtxMenu: vi.fn() },
    createNodeRaw: vi.fn(), assignToGroup: vi.fn(), refresh: vi.fn(async () => {}),
  } as unknown as Parameters<typeof useBoardWorkspace>[0];
  const { board, actions } = useBoardWorkspace({ ...options, graphView: useGraphViewState() });
  return <PaneCommandsActive.Provider value={true}>
    <KnowledgeWorkspace arrange={arrange} board={board} actions={actions} mobileView="graph" onClickWikilink={vi.fn()} />
  </PaneCommandsActive.Provider>;
}

function mount(cards = start) {
  resetAppState({ online: true, data: { ...noWorkspaceData, nodes: [note("r"), note("a"), note("b", "a"), note("c", "a")], tags: [] }, activeCanvas: boardOf("r", cards) });
  const arrange = createRef<Arrange>() as React.RefObject<Arrange | null>;
  render(<Harness arrange={arrange} />);
  return arrange;
}
const saved = (times: number) => waitFor(() => expect(world.save).toHaveBeenCalledTimes(times));
const button = (name: "Undo" | "Redo") => screen.getByRole("button", { name });
const press = async (name: "Undo" | "Redo") => { await act(async () => { button(name).click(); }); };

beforeEach(() => {
  setLocalePref("en");
  localStorage.clear();
  bindAccountStorage("board-arrange-undo-test", "");
  resetOwnerViews();
  vi.clearAllMocks();
  // The writer's answer: the saved layout becomes the board's.
  world.save.mockImplementation(async (id: string, data: Canvas["data"]) => {
    const active = getAppState().activeCanvas;
    if (active?.id === id) act(() => setAppState({ activeCanvas: { ...active, data } }));
  });
});
afterEach(cleanup);
// (loaded on first use in the app: a first load that outlasts a test's short wait would write into the next one's board)
beforeAll(() => import("../lib/boardTidy"));

it.each(["tidy", "tree"] as const)("%s: a same-content update before the arrangement lands does not lose the undo", async (kind) => {
  const arrange = mount();
  act(() => arrange.current!(kind));
  showBoard(start);
  await saved(1);
  const arranged = places();
  expect(arranged).not.toEqual(start);
  await press("Undo");
  await saved(2);
  expect(places()).toEqual(start);
  await press("Redo");
  await saved(3);
  expect(places()).toEqual(arranged);
});

it("undo puts back only the cards tidy moved, and keeps one that was moved again since", async () => {
  const arrange = mount();
  act(() => arrange.current!("tidy"));
  await saved(1);
  const arranged = places();
  showBoard(arranged.map((c) => c.nodeId === "b" ? { ...c, x: 4000, y: 4000 } : c));
  await press("Undo");
  await saved(2);
  expect(places()).toEqual(start.map((c) => c.nodeId === "b" ? { ...c, x: 4000, y: 4000 } : c));
  expect(getAppState().toasts.at(-1)?.message).toMatch(/^1 item/);
});

it("a card that tidy did not move is not part of its undo", async () => {
  const first = mount();
  act(() => first.current!("tidy"));
  await saved(1);
  const tidied = places();
  cleanup();
  world.save.mockClear();
  const arrange = mount(tidied.map((c) => c.nodeId === "b" ? { ...c, x: 4000 } : c));
  act(() => arrange.current!("tidy"));
  await saved(1);
  // "a" stayed where it was; another device then moves it.
  showBoard(places().map((c) => c.nodeId === "a" ? { ...c, x: -500 } : c));
  const before = getAppState().toasts.length;
  await press("Undo");
  await saved(2);
  expect(places().find((c) => c.nodeId === "a")!.x).toBe(-500);
  expect(places().find((c) => c.nodeId === "b")!.x).toBe(4000);
  expect(getAppState().toasts).toHaveLength(before);
});

it("tidying a tidy board writes nothing and adds no undo step", async () => {
  const first = mount();
  act(() => first.current!("tidy"));
  await saved(1);
  const tidied = places();
  cleanup();
  world.save.mockClear();
  const arrange = mount(tidied);
  await act(async () => { arrange.current!("tidy"); await new Promise((done) => setTimeout(done, 20)); });
  expect(world.save).not.toHaveBeenCalled();
  expect(button("Undo")).toHaveProperty("disabled", true);
});

it("arranging is dropped when the board changes while it is being worked out", async () => {
  const arrange = mount();
  act(() => arrange.current!("tidy"));
  showBoard([{ nodeId: "a", x: 1, y: 1 }], "other");
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  expect(world.save).not.toHaveBeenCalled();
  expect(button("Undo")).toHaveProperty("disabled", true);
});
