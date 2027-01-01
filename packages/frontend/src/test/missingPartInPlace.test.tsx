// A screen whose file did not arrive, inside the open workspace: only its own spot says so, the rest stays, and it is
// asked for again when the connection comes back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Suspense, type ComponentType, type ReactElement, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import AppErrorBoundary from "../components/AppErrorBoundary";
import OptionalPartBoundary from "../components/OptionalPartBoundary";
import { MissingPartsAsToast, MissingPartsInPlace } from "../components/MissingPart";
import { lazyWithReload, markWorkspaceShown, resetChunkReloadForTests } from "../lib/lazyWithReload";
import { resetAppState, useAppSelector } from "../lib/appStore";

const TITLE = "This part can't be opened right now";

/** A screen that cannot be fetched until `arrive()`. */
function part() {
  let here = false;
  const factory = vi.fn(async (): Promise<{ default: () => ReactElement }> => {
    if (!here) throw new TypeError("Failed to fetch dynamically imported module: https://x/_astro/Part.abc123.js");
    return { default: () => <div>the part</div> };
  });
  return { factory, Part: lazyWithReload(factory) as ComponentType, arrive: () => { here = true; } };
}

const settle = () => act(async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); });
const reconnect = async () => { act(() => { window.dispatchEvent(new Event("online")); }); await settle(); };
const workspace = (children: ReactNode) => (
  <AppErrorBoundary><textarea aria-label="note" defaultValue="being written" /><Suspense fallback={null}>{children}</Suspense></AppErrorBoundary>
);
function Toasts() {
  const toasts = useAppSelector((s) => s.toasts);
  return <ul>{toasts.map((toast) => <li key={toast.id} data-testid="toast">{toast.message}{toast.action && <button>{toast.action.label}</button>}</li>)}</ul>;
}

beforeEach(() => {
  resetChunkReloadForTests();
  resetAppState();
  sessionStorage.clear();
  markWorkspaceShown();
  vi.spyOn(console, "error").mockImplementation(() => {});
  // The server still has the file: the request was lost on the way.
  vi.stubGlobal("fetch", vi.fn(async () => new Response("export {}", { status: 200, headers: { "content-type": "text/javascript" } })));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("a missing part of the open workspace", () => {
  it("says so in its own spot, leaves the note, and opens by itself when the connection is back", async () => {
    const { Part, arrive } = part();
    render(workspace(<MissingPartsInPlace><Part /></MissingPartsInPlace>));
    await settle();
    expect(screen.getByRole("status").textContent).toContain(TITLE);
    expect(screen.queryByRole("alert")).toBeNull();
    const note = screen.getByLabelText("note");
    arrive();
    await reconnect();
    expect(screen.getByText("the part")).toBeTruthy();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.getByLabelText("note")).toBe(note);
  });

  it("stays as it is when the file still does not arrive", async () => {
    const { Part, factory } = part();
    render(workspace(<MissingPartsInPlace><Part /></MissingPartsInPlace>));
    await settle();
    const asked = factory.mock.calls.length;
    await reconnect();
    expect(factory.mock.calls.length).toBeGreaterThan(asked);
    expect(screen.getByRole("status").textContent).toContain(TITLE);
  });

  it("asks again when the spot is opened again", async () => {
    const { Part, arrive } = part();
    const at = (open: boolean) => workspace(<MissingPartsInPlace>{open && <Part />}</MissingPartsInPlace>);
    const view = render(at(true));
    await settle();
    view.rerender(at(false));
    arrive();
    view.rerender(at(true));
    await settle();
    expect(screen.getByText("the part")).toBeTruthy();
  });

  it("a dialog says it in a toast with the reload, and comes up when the connection is back", async () => {
    const { Part, arrive } = part();
    render(<>{workspace(<MissingPartsAsToast><Part /></MissingPartsAsToast>)}<Toasts /></>);
    await settle();
    expect(screen.getByTestId("toast").textContent).toContain(TITLE);
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    arrive();
    await reconnect();
    expect(screen.getByText("the part")).toBeTruthy();
    expect(screen.queryByTestId("toast")).toBeNull(); // nothing left saying it cannot be opened
  });

  it("a part the app can do without says nothing, and comes up when the connection is back", async () => {
    const { Part, arrive } = part();
    render(workspace(<MissingPartsInPlace><OptionalPartBoundary part="test"><Part /></OptionalPartBoundary></MissingPartsInPlace>));
    await settle();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    arrive();
    await reconnect();
    expect(screen.getByText("the part")).toBeTruthy();
  });

  // jsdom lays nothing out: an element's box is its data-top/data-h; the message is 150 high at the top.
  const layOut = () => vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const height = this.getAttribute("role") === "status" ? 150 : Number(this.dataset.h ?? 0);
    return { top: 0, bottom: height, height } as DOMRect;
  });

  for (const [what, spot] of [
    ["a low row of buttons", (child: ReactNode) => <div data-testid="spot" data-h="150" style={{ display: "flex" }}><button data-h="32">＋</button>{child}</div>],
    ["a spot of fixed low height", (child: ReactNode) => <div data-testid="spot" data-h="48"><button data-h="32">＋</button><div>{child}</div></div>],
  ] as const) {
    it(`${what} keeps its shape: a toast instead`, async () => {
      layOut();
      const { Part, arrive } = part();
      render(<>{workspace(<MissingPartsInPlace>{spot(<Part />)}</MissingPartsInPlace>)}<Toasts /></>);
      await settle();
      expect(screen.getByTestId("spot").textContent).toBe("＋");
      expect(screen.getByTestId("toast").textContent).toContain(TITLE);
      arrive();
      await reconnect();
      expect(screen.getByText("the part")).toBeTruthy();
      expect(screen.queryByTestId("toast")).toBeNull();
    });
  }

  it("a column that grows with the message says it there, however little it held", async () => {
    layOut();
    const { Part } = part();
    render(<>{workspace(<MissingPartsInPlace><div data-testid="spot" data-h="198"><div data-h="48">tabs</div><Part /></div></MissingPartsInPlace>)}<Toasts /></>);
    await settle();
    expect(screen.getByTestId("spot").textContent).toContain(TITLE);
    expect(screen.queryByTestId("toast")).toBeNull();
  });

  it("outside the workspace the app-wide screen still answers", async () => {
    const { Part } = part();
    render(workspace(<Part />));
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load this part of Onden");
  });
});
