// A menu, a bottom panel or a dialog whose file did not arrive says so in a toast: where it would have been mounted
// (the row of view tabs, the sidebar's head) nothing is added, so nothing there moves.
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MissingPartsInPlace } from "../components/MissingPart";
import OverviewSidebar from "../components/OverviewSidebar";
import { ViewTabs } from "../components/viewTabs";
import { noWorkspaceData } from "../lib/api";
import { resetAppState, useAppSelector } from "../lib/appStore";
import { markWorkspaceShown, resetChunkReloadForTests } from "../lib/lazyWithReload";
import { sidebarGroups } from "./fixtures/sidebarGroups";

const gone = vi.hoisted(() => () => new TypeError("Failed to fetch dynamically imported module: https://x/_astro/Part.abc123.js"));
vi.mock("../components/collections", async (original) => ({
  ...await original<typeof import("../components/collections")>(),
  loadAddViewMenu: () => Promise.reject(gone()),
}));
vi.mock("../components/CreateSheet", () => ({ get default(): never { throw gone(); } }));
vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(), searchNodes: vi.fn(async () => []), bodiesDownloaded: vi.fn(async () => true), getPendingWrites: vi.fn(async () => []) }));

const TITLE = "This part can't be opened right now";
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); });
function Toasts() {
  const toasts = useAppSelector((s) => s.toasts);
  return <ul>{toasts.map((toast) => <li key={toast.id} data-testid="toast">{toast.message}</li>)}</ul>;
}
const shape = (root: Element) => [...root.querySelectorAll("*")].map((el) => `${el.tagName}.${el.getAttribute("class") ?? ""}`);

beforeEach(() => {
  resetChunkReloadForTests();
  resetAppState({ data: { ...noWorkspaceData, nodes: [{ id: "a", title: "Alpha", slug: "a", markdown: "", node_type: "content", source_type: "manual" }] }, online: true });
  sessionStorage.clear();
  markWorkspaceShown();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async () => new Response("export {}", { status: 200, headers: { "content-type": "text/javascript" } })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function opens(ui: React.ReactElement, button: string) {
  const view = render(<><div data-testid="page"><MissingPartsInPlace>{ui}</MissingPartsInPlace></div><Toasts /></>);
  await settle();
  const page = screen.getByTestId("page");
  const before = shape(page);
  fireEvent.click(screen.getByRole("button", { name: button }));
  await settle();
  expect(screen.getByTestId("toast").textContent).toContain(TITLE);
  expect(shape(page)).toEqual(before);
  return view;
}

describe("a floating layer whose file did not arrive", () => {
  it("the view tabs' ＋: a toast, and nothing added to the row", async () => {
    await opens(<ViewTabs owner={{ kind: "node", id: "00000000-0000-4000-8000-00000000a001", name: "Reading list" }}
      activeKey="content" earnsWhiteboard={false} canManage onSelect={() => {}} />, "Add a view");
  });

  it("the sidebar's ＋: a toast, and nothing added to the sidebar", async () => {
    await opens(<OverviewSidebar {...sidebarGroups()} />, "Create");
  });
});
