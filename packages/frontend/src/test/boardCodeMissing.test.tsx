// @vitest-environment jsdom
// The board's hooks are a file of their own. When it does not load, the board says why and offers a reload, the
// right-click menu says so too, and the file is asked for again when the connection comes back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import BoardControllerLoader from "../components/BoardControllerLoader";
import BoardScreen from "../components/BoardScreen";
import WorkspaceContextMenu from "../components/workspace/WorkspaceContextMenu";
import { boardController } from "../hooks/boardController";
import { getAppState, resetAppState, setOnline } from "../lib/appStore";

const file = vi.hoisted(() => ({ missing: true }));
vi.mock("../components/BoardController", () => ({
  default: () => {
    if (file.missing) throw new TypeError("Failed to fetch dynamically imported module: /_astro/BoardController.js");
    return <p>board code is here</p>;
  },
}));

beforeEach(() => { file.missing = true; resetAppState({ online: true }); });
afterEach(() => { vi.restoreAllMocks(); resetAppState(); });

// Mounted inside an awaited act: React holds back the retry of a suspended first render made outside one.
const mount = (node: React.ReactElement) => act(async () => render(node));
const loader = () => <BoardControllerLoader {...({} as Parameters<typeof BoardControllerLoader>[0])} />;

describe("the board's code did not load", () => {
  it("says why where the board would be, and offers a reload", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const view = await mount(<>{loader()}<BoardScreen {...({} as Parameters<typeof BoardScreen>[0])} /></>);
    await waitFor(() => expect(view.getByRole("alert").textContent).toContain("reload"), { timeout: 5000 });
    expect(view.getByRole("alert").textContent).toContain("whiteboard didn't load");
    expect(view.getByRole("button", { name: "Reload" })).not.toBeNull();
  });

  it("asks for the file again when the connection comes back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const view = await mount(loader());
    await waitFor(() => expect(boardController.codeMissing()).toBe(true));
    file.missing = false;
    act(() => setOnline(false));
    act(() => setOnline(true));
    await waitFor(() => expect(view.container.textContent).toContain("board code is here"));
    expect(boardController.codeMissing()).toBe(false);
  });

  it("asks again when the browser's network returns, though the app never saw the server go", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const view = await mount(loader());
    await waitFor(() => expect(boardController.codeMissing()).toBe(true));
    file.missing = false;
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(view.container.textContent).toContain("board code is here"));
  });

  it("says why when the right-click menu cannot open", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onClose = vi.fn();
    await mount(loader());
    await waitFor(() => expect(boardController.codeMissing()).toBe(true));
    render(<WorkspaceContextMenu {...({ onClose, menu: {} } as unknown as Parameters<typeof WorkspaceContextMenu>[0])} />);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(getAppState().toasts.map((toast) => toast.message).join()).toContain("whiteboard didn't load");
  });
});
