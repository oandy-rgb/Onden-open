import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, render, renderHook, screen, fireEvent } from "@testing-library/react";
import { Menu, MenuItem, Popover } from "../components/ui/Popover";
import { usePopover } from "../components/ui/usePopover";
import { useDismiss } from "../hooks/useEscapeKey";
import "../hooks/useUrlLocation"; // registers the history entries Back uses without CloseWatcher
import { installFakeCloseWatcher, liveWatchers } from "./fakeCloseWatcher";

// Back (history Back: Firefox, a browser without CloseWatcher) closes the newest open menu, popover or panel and leaves
// the page: the address and the page underneath stay. Every shared floating surface gets this from useDismiss.

const flush = () => new Promise((r) => setTimeout(r, 30));
const back = async () => { await act(async () => { window.history.back(); await flush(); }); };

function Surfaces() {
  const [kind, setKind] = useState<"menu" | "popover" | null>(null);
  const close = () => setKind(null);
  const pop = usePopover<HTMLButtonElement>({ open: kind === "menu" || kind === "popover", onClose: close });
  return (
    <div>
      <button type="button" ref={pop.anchor} onClick={() => setKind("menu")}>menu</button>
      <button type="button" onClick={() => setKind("popover")}>popover</button>
      {kind === "menu" && <Menu popover={pop} label="More"><MenuItem onSelect={() => {}}>Item</MenuItem></Menu>}
      {kind === "popover" && <Popover popover={pop} label="Pane"><p>body</p></Popover>}
    </div>
  );
}

describe("Back closes the open surface first", () => {
  beforeEach(async () => {
    await flush();
    window.history.replaceState(null, "", "/?view=notes&node=n1");
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each([
    ["menu", () => screen.queryByRole("menu", { name: "More" })],
    ["popover", () => screen.queryByText("body")],
  ] as const)("a %s: Back closes it, the address stays", async (name, shown) => {
    render(<Surfaces />);
    fireEvent.click(screen.getByRole("button", { name }));
    expect(shown()).not.toBeNull();
    const address = window.location.href;
    await back();
    expect(shown()).toBeNull();
    expect(window.location.href).toBe(address);
  });

  it("two surfaces: each Back closes only the newest", async () => {
    const closed: string[] = [];
    renderHook(() => useDismiss(() => { closed.push("panel"); }, true));
    renderHook(() => useDismiss(() => { closed.push("menu"); }, true));
    await back();
    expect(closed).toEqual(["menu"]);
  });

  it("closing a surface by itself leaves no extra step behind", async () => {
    const start = window.location.href;
    const { rerender } = renderHook(({ open }) => useDismiss(() => {}, open), { initialProps: { open: true } });
    rerender({ open: false });
    await act(async () => { await flush(); });
    expect(window.location.href).toBe(start);
    expect(window.history.state?.ondenDepth ?? 0).toBe(0);
  });

  it("two surfaces closed in the same update leave no extra step behind", async () => {
    const start = window.location.href;
    const { rerender } = renderHook(({ open }) => {
      useDismiss(() => {}, open);
      useDismiss(() => {}, open);
    }, { initialProps: { open: true } });
    expect(window.history.state?.ondenDepth).toBe(2);
    rerender({ open: false });
    await act(async () => { await flush(); });
    expect(window.location.href).toBe(start);
    expect(window.history.state?.ondenDepth ?? 0).toBe(0);
  });

  it("the outer surface closed alone keeps the inner one's entry", async () => {
    const closed: string[] = [];
    const { rerender } = renderHook(({ outer }) => {
      useDismiss(() => { closed.push("outer"); }, outer);
      useDismiss(() => { closed.push("inner"); }, true);
    }, { initialProps: { outer: true } });
    rerender({ outer: false });
    await act(async () => { await flush(); });
    expect(window.history.state?.ondenDepth).toBe(2);
    await back();
    expect(closed).toEqual(["inner"]);
  });

  it("a menu item that opens a panel: the panel's entry takes the menu's place, and Back closes the panel", async () => {
    const closed: string[] = [];
    const { rerender } = renderHook(({ menu, panel }) => {
      useDismiss(() => { closed.push("menu"); }, menu);
      useDismiss(() => { closed.push("panel"); }, panel);
    }, { initialProps: { menu: true, panel: false } });
    const menuDepth = window.history.state?.ondenDepth;
    // One click: the menu closes and the panel opens in the same task.
    rerender({ menu: false, panel: true });
    await act(async () => { await flush(); });
    expect(window.history.state?.ondenDepth).toBe(menuDepth);
    expect(closed).toEqual([]);
    await back();
    expect(closed).toEqual(["panel"]);
    expect(window.history.state?.ondenDepth ?? 0).toBe(0);
  });

  it("with CloseWatcher the browser's close request is used and no history entry is pushed", () => {
    installFakeCloseWatcher();
    const depth = window.history.length;
    renderHook(() => useDismiss(() => {}, true));
    expect(liveWatchers()).toHaveLength(1);
    expect(window.history.length).toBe(depth);
  });
});
