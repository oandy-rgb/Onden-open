// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import MobileNav from "../components/MobileNav";
import { AppNavigation } from "../components/AppTopbar";
import NavigationSetting from "../settings/NavigationSetting";
import { resetAppState } from "../lib/appStore";
import { noWorkspaceData } from "../lib/api";
import { navLayoutStore } from "../lib/navLayoutStore";
import type { NavLayout } from "../lib/navLayout";
import { usedFixture } from "./helpers/moduleUse";

// 「釘到導覽列」 on the real surfaces: the phone's bar and 更多 sheet, the
// desktop top bar, Settings › 導覽列. The server is a fake that keeps what it
// is sent (vi.mock below); every test starts from the default layout.

let serverValue: unknown = null;
vi.mock("../lib/data/onlineWrite", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/data/onlineWrite")>(),
  sendWrite: vi.fn(async (_method: string, _path: string, body: { value: unknown }) => { serverValue = body.value; return { value: body.value }; }),
}));
vi.mock("../lib/data/reads", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/data/reads")>();
  return { ...real, reads: { ...real.reads, people: { ...real.reads.people, myPref: vi.fn(async () => ({ value: serverValue })) } } };
});
vi.mock("../lib/auth-client", () => ({ authClient: { useSession: () => ({ data: null }) } }));

function withModules(imported: string[]) {
  // Tasks is on in every case here: its page is the nav's first destination.
  const modules = ["tasks", ...imported];
  resetAppState({ data: { ...noWorkspaceData, ...usedFixture(modules), workspace: { ...noWorkspaceData.workspace, modules }, actor_is_owner: false } });
}
async function storeLayout(layout: NavLayout | null) {
  await act(async () => { navLayoutStore.save(layout); await navLayoutStore.sync(); });
}

/** The shell the app is in, as hooks/useIsMobile reads it (≤900px = phone). */
function setShell(shell: "phone" | "desktop") {
  window.matchMedia = vi.fn((query: string) => ({
    matches: shell === "phone" && query.includes("max-width: 900px"), media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}
const realMatchMedia = window.matchMedia;

beforeEach(async () => {
  setShell("phone");
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { this.open = true; });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { this.open = false; });
  withModules(["rss", "website", "review"]);
  await storeLayout(null);
});
afterEach(() => { vi.restoreAllMocks(); window.matchMedia = realMatchMedia; });

function renderPhone() {
  const props = { mode: "notes" as const, setMode: vi.fn(), onCapture: vi.fn(), onOpenFeature: vi.fn(), onOpenModule: vi.fn() };
  render(<MobileNav account={{ onOpenSettings: () => {}, onOpenMembers: () => {} }} {...props} />);
  return props;
}
const bar = () => within(screen.getByRole("navigation", { name: "Primary" })).getAllByRole("button")
  .map((b) => b.textContent || b.getAttribute("aria-label"));
const openMore = () => fireEvent.click(screen.getByRole("button", { name: /^More($| —)/ }));
const sheet = () => screen.getByRole("dialog", { name: "More" });

describe("pinning on the phone", () => {
  it("never edited, the bar is Notes · Capture · Schedule · More: Graph is not pinned but can be", () => {
    renderPhone();
    expect(bar()).toEqual(["Notes", "Capture", "Schedule", "More"]);
  });

  it("a long press on a 更多 row pins it; it leaves 更多 and takes a slot", async () => {
    const props = renderPhone();
    openMore();
    // Android's long press (and a right click) arrive as contextmenu.
    fireEvent.contextMenu(within(sheet()).getByRole("button", { name: "Reading" }));
    fireEvent.click(within(sheet()).getByRole("menuitem", { name: "Pin to navigation bar" }));
    expect(bar()).toEqual(["Notes", "Schedule", "Capture", "Reading", "More"]);
    expect(within(sheet()).queryByRole("button", { name: "Reading" })).toBeNull();
    // The slot opens the reading hub on its section.
    fireEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name: "Reading" }));
    expect(props.onOpenModule).toHaveBeenCalledWith("rss");
    await waitFor(() => expect(serverValue).toEqual({ order: ["tasks", "reading", "graph", "review", "website"], phone: 2 }));
  });

  it("a held touch opens the same menu, and the click that ends it does not open the row", () => {
    vi.useFakeTimers();
    try {
      const props = renderPhone();
      openMore();
      const row = within(sheet()).getByRole("button", { name: "Graph" });
      fireEvent.pointerDown(row, { button: 0, clientX: 10, clientY: 10 });
      act(() => { vi.advanceTimersByTime(600); });
      fireEvent.pointerUp(row);
      fireEvent.click(row);
      expect(props.setMode).not.toHaveBeenCalled();
      expect(within(sheet()).getByRole("menuitem", { name: "Pin to navigation bar" })).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it("「編輯」 opens Settings › 導覽列, the one editor: ⊕ joins the bar, and on a full bar asks which one to give up", async () => {
    await storeLayout({ order: ["tasks", "timeline"], phone: 2 });
    renderPhone();
    render(<NavigationSetting />);
    fireEvent.click(screen.getByRole("button", { name: "Pin “Graph” to the navigation bar" }));
    expect(bar()).toEqual(["Notes", "Schedule", "Capture", "Workspace changes", "Graph", "More"]);
    // Full (3 of 3): ⊕ asks what to swap out, as the pin menus do.
    fireEvent.click(screen.getByRole("button", { name: "Pin “Website” to the navigation bar" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Graph" }));
    expect(bar()).toEqual(["Notes", "Schedule", "Capture", "Workspace changes", "Website", "More"]);
  });

  it("arrows appear on the selected row only; ⊖ removes; a long press on a slot removes too", async () => {
    await storeLayout({ order: ["tasks", "timeline", "graph"], phone: 3 });
    renderPhone();
    render(<NavigationSetting />);
    expect(screen.queryByRole("button", { name: /^Move /})).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reorder “Graph”" }));
    expect(screen.getAllByRole("button", { name: /^Move “/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Move “Graph” up" }));
    expect(bar()).toEqual(["Notes", "Schedule", "Capture", "Graph", "Workspace changes", "More"]);
    fireEvent.click(screen.getByRole("button", { name: "Reorder “Schedule”" }));
    expect(screen.getByRole("button", { name: "Move “Schedule” up" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Remove “Schedule” from the navigation bar" }));
    expect(bar()).toEqual(["Notes", "Graph", "Capture", "Workspace changes", "More"]);
    fireEvent.contextMenu(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name: "Workspace changes" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove from navigation bar" }));
    expect(bar()).toEqual(["Notes", "Capture", "Graph", "More"]);
  });
});

const rowOf = (id: string) => document.querySelector<HTMLElement>(`.nav-reorder-list li[data-destination="${id}"]`)!;

describe("the desktop bar and a removed module", () => {
  const labels = () => within(screen.getByRole("navigation", { name: "Primary" })).getAllByRole("button").map((b) => b.textContent);
  const renderDesktop = () => {
    const props = { mode: "notes" as const, setMode: vi.fn(), onOpenModule: vi.fn(), onOpenFeature: vi.fn() };
    return { props, view: render(<AppNavigation {...props} />) };
  };

  it("shows the pinned list; the rest are in 「更多 ▾」", async () => {
    await storeLayout({ order: ["reading", "tasks"], phone: 1 });
    renderDesktop();
    expect(labels()).toEqual(["Notes", "Reading", "Schedule", "More"]);
    fireEvent.click(screen.getByRole("button", { name: /^More($| —)/ }));
    expect(within(screen.getByRole("menu", { name: "More" })).getAllByRole("menuitem").map((i) => i.textContent))
      .toEqual(["Graph", "Workspace changes", "Review", "Website", "Customize navigation bar…"]);
  });

  it("a removed module leaves the bar without a gap, and importing it again does not restore the pin", async () => {
    await storeLayout({ order: ["tasks", "reading", "website"], phone: 2 });
    const { props, view } = renderDesktop();
    expect(labels()).toEqual(["Notes", "Schedule", "Reading", "Website", "More"]);
    act(() => withModules(["website", "review"]));
    view.rerender(<AppNavigation {...props} />);
    expect(labels()).toEqual(["Notes", "Schedule", "Website", "More"]);
    await waitFor(() => expect(serverValue).toEqual({ order: ["tasks", "website"], phone: 1 }));
    act(() => withModules(["rss", "website", "review"]));
    view.rerender(<AppNavigation {...props} />);
    expect(labels()).toEqual(["Notes", "Schedule", "Website", "More"]);
  });

  it("a right click offers 「從導覽列移除」", () => {
    renderDesktop();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Graph" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove from navigation bar" }));
    expect(labels()).toEqual(["Notes", "Schedule", "Review", "Reading", "Website", "More"]);
  });
});

describe("Settings › 導覽列", () => {
  const rows = () => within(screen.getByRole("list", { name: "Navigation bar" })).getAllByRole("listitem")
    .map((li) => li.dataset.destination!);
  const inMore = () => within(screen.getByRole("list", { name: "In More" })).getAllByRole("listitem").map((li) => li.dataset.destination!);
  // Past the phone's cut: in the phone's 更多, and on the computer's bar.
  const onComputer = () => [...(screen.queryByRole("list", { name: "Also on the computer’s bar" })?.querySelectorAll<HTMLElement>("li[data-destination]") ?? [])]
    .map((li) => li.dataset.destination!);
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  it("is the only editor: 「更多」 is a locked row, 「恢復預設」 is always there, the inbox is not a row", () => {
    render(<NavigationSetting />);
    expect(screen.getByTestId("nav-settings")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
    const more = rowOf("more");
    expect(more.className).toContain("nav-reorder-row--fixed");
    expect(within(more).queryByRole("button")).toBeNull();
    expect(screen.getByRole("button", { name: "Reset" })).toBeInTheDocument();
    expect(document.querySelector('[data-destination="capture"]:not(.nav-bar-preview-slot)')).toBeNull();
  });

  describe("the preview is the phone's bar", () => {
    const previewIds = () => [...document.querySelectorAll<HTMLElement>(".nav-bar-preview > li:not(.is-beyond)")].map((li) => li.dataset.destination);
    const realIds = () => [...screen.getByRole("navigation", { name: "Primary" }).children].map((el) =>
      (el as HTMLElement).dataset.destination ?? (el.classList.contains("mobile-nav-capture") ? "capture" : "more"));

    for (const pins of [0, 1, 2, 3]) {
      it(`with ${pins} pinned the order is the same as MobileNav's, ＋ and 更多 included`, async () => {
        await storeLayout({ order: ["tasks", "graph", "review", "reading"].slice(0, pins), phone: pins });
        renderPhone();
        render(<NavigationSetting />);
        expect(previewIds()).toEqual(realIds());
        expect(previewIds()).toContain("capture");
        expect(previewIds().at(-1)).toBe("more");
        // ＋ and 更多 are not controls.
        expect(document.querySelector(".nav-bar-preview button")).toBeNull();
      });
    }

    it("entries past the phone's share are not drawn or listed in its bar: they have their own list, the computer's", async () => {
      await storeLayout({ order: ["tasks", "graph"], phone: 1 });
      render(<NavigationSetting />);
      const all = [...document.querySelectorAll<HTMLElement>(".nav-bar-preview > li")];
      expect(all.map((li) => li.dataset.destination)).toEqual(["notes", "capture", "tasks", "more"]);
      expect(rows()).toEqual(["notes", "tasks", "more"]);
      expect(onComputer()).toEqual(["graph"]);
      expect(inMore()).not.toContain("graph");
    });

    it("with every row on the phone, 更多 is the list's last row", async () => {
      await storeLayout({ order: ["tasks", "graph"], phone: 2 });
      render(<NavigationSetting />);
      expect(rows()).toEqual(["notes", "tasks", "graph", "more"]);
    });
  });

  it("reorders inside the phone's bar by keyboard and arrows, moves with ⊖ / ⊕, and resets", async () => {
    await storeLayout({ order: ["tasks", "graph", "review"], phone: 3 });
    render(<NavigationSetting />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Reorder “Schedule”" }), { key: "ArrowDown" });
    expect(rows()).toEqual(["notes", "graph", "tasks", "review", "more"]);
    // Tapping a handle shows the buttons for that row alone; the last row of the phone's bar cannot go down.
    expect(screen.queryByRole("button", { name: /^Move /})).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reorder “Review”" }));
    expect(screen.getByRole("button", { name: "Move “Review” down" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Move “Review” up" }));
    expect(rows()).toEqual(["notes", "graph", "review", "tasks", "more"]);
    // ⊖ takes an entry out of the phone's bar (the computer's keeps it), ⊕ puts it back.
    fireEvent.click(screen.getByRole("button", { name: "Remove “Review” from the navigation bar" }));
    expect(rows()).not.toContain("review");
    expect(onComputer()).toContain("review");
    await waitFor(() => expect(serverValue).toEqual({ order: ["graph", "tasks", "review"], phone: 2 }));
    fireEvent.click(screen.getByRole("button", { name: "Pin “Review” to the navigation bar" }));
    expect(rows()).toEqual(["notes", "graph", "tasks", "review", "more"]);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(rows()).toEqual(["notes", "tasks", "more"]);
    await waitFor(() => expect(serverValue).toBeNull());
  });

  it("dragging below 更多 takes a row out of the phone's bar; above it, the row stays in", async () => {
    await storeLayout({ order: ["tasks", "graph", "review"], phone: 2 });
    render(<NavigationSetting />);
    expect(rows()).toEqual(["notes", "tasks", "graph", "more"]);
    // Drag `id` by its handle onto the upper or lower half of the row of `over`.
    const dragOnto = (name: string, over: string, half: "upper" | "lower") => {
      const target = rowOf(over);
      vi.spyOn(target, "getBoundingClientRect").mockReturnValue({ top: 100, height: 40 } as DOMRect);
      document.elementFromPoint = () => target;
      const handle = screen.getByRole("button", { name: `Reorder “${name}”` });
      fireEvent.pointerDown(handle, { pointerId: 1 });
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 10, clientY: half === "upper" ? 105 : 135 });
      fireEvent.pointerUp(handle, { pointerId: 1 });
    };
    try {
      dragOnto("Graph", "tasks", "upper");
      expect(rows()).toEqual(["notes", "graph", "tasks", "more"]);
      dragOnto("Graph", "more", "lower");
      expect(rows()).toEqual(["notes", "tasks", "more"]);
      expect(onComputer()).toContain("graph");
      await waitFor(() => expect(serverValue).toEqual({ order: ["tasks", "graph", "review"], phone: 1 }));
    } finally {
      delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it("「在「更多」裡」 is one list in the order of the phone's 更多: 時間 first, then 整理, then 功能", async () => {
    await storeLayout({ order: [], phone: 0 });
    render(<NavigationSetting />);
    expect(screen.getAllByRole("heading", { level: 5 }).map((h) => h.textContent)).toEqual(["On the bar", "In More"]);
    expect(inMore().slice(0, 3)).toEqual(["tasks", "timeline", "graph"]);
  });

  it("what only the computer's bar holds can be removed and reordered on the phone, and reaches the phone's bar", async () => {
    await storeLayout({ order: ["tasks", "graph", "review", "website"], phone: 1 });
    render(<NavigationSetting />);
    expect(onComputer()).toEqual(["graph", "review", "website"]);
    fireEvent.keyDown(screen.getByRole("button", { name: "Reorder “Review”" }), { key: "ArrowDown" });
    expect(onComputer()).toEqual(["graph", "website", "review"]);
    press("Remove “Graph” from the computer’s bar");
    expect(onComputer()).toEqual(["website", "review"]);
    expect(inMore()).toContain("graph");
    await waitFor(() => expect(serverValue).toEqual({ order: ["tasks", "website", "review"], phone: 1 }));
    press("Pin “Website” to the navigation bar");
    expect(rows()).toEqual(["notes", "tasks", "website", "more"]);
    expect(onComputer()).toEqual(["review"]);
  });

  it("on a full phone bar ⊕ can also pin to the computer's bar alone", async () => {
    await storeLayout({ order: ["tasks", "timeline", "graph"], phone: 3 });
    render(<NavigationSetting />);
    press("Pin “Review” to the navigation bar");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Only on the computer’s bar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rows()).toEqual(["notes", "tasks", "timeline", "graph", "more"]);
    expect(onComputer()).toEqual(["review"]);
    // Already there: the question for it offers the swap alone.
    press("Pin “Review” to the navigation bar");
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: "Only on the computer’s bar" })).toBeNull();
  });

  it("pinning to the computer's bar alone, or swapping, ends with the focus on that row", async () => {
    await storeLayout({ order: ["tasks", "timeline", "graph"], phone: 3 });
    render(<NavigationSetting />);
    const focusedRow = () => document.activeElement?.closest("li[data-destination]")?.getAttribute("data-destination");
    press("Pin “Review” to the navigation bar");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Only on the computer’s bar" }));
    expect(focusedRow()).toBe("review");
    expect(screen.getByRole("status").textContent).toBe("“Review” is now 1 of 1 in “Also on the computer’s bar”");
    press("Pin “Review” to the navigation bar");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Graph" }));
    expect(focusedRow()).toBe("review");
    expect(screen.getByRole("status").textContent).toBe("“Review” is now 3 of 3 on the bar");
  });

  it("⊕ joins the phone's bar while it has room", () => {
    render(<NavigationSetting />);
    fireEvent.click(screen.getByRole("button", { name: "Pin “Graph” to the navigation bar" }));
    expect(rows()).toEqual(["notes", "tasks", "graph", "more"]);
    // 標籤 is no destination: the editor never lists it.
    expect(screen.queryByRole("button", { name: /“Tags”/ })).toBeNull();
  });
});

describe("Settings › 導覽列 follows the shell", () => {
  const phoneSlots = () => document.querySelectorAll(".nav-bar-preview");
  const desktopBar = () => document.querySelector<HTMLElement>(".nav-desktop-preview .app-primary-nav--preview");
  const barIds = () => [...desktopBar()!.querySelectorAll<HTMLElement>("[data-destination]")].map((el) => el.dataset.destination!);
  const listIds = () => [...screen.getByRole("list", { name: "Navigation bar" }).querySelectorAll<HTMLElement>("li[data-destination]")].map((li) => li.dataset.destination!);
  const marked = () => within(screen.getByRole("list", { name: "Navigation bar" })).queryAllByText("In More menu").map((n) => n.closest("li")!.dataset.destination!);

  /** jsdom has no layout: every button is 100px wide in a bar that is `width` wide. */
  function barWidth(width: number) {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  }

  it("on the desktop shell the preview is the real top bar, and the phone's bar is not drawn", () => {
    setShell("desktop");
    render(<NavigationSetting />);
    expect(phoneSlots()).toHaveLength(0);
    expect(barIds().slice(0, 3)).toEqual(["notes", "tasks", "graph"]);
    expect(within(desktopBar()!).getByText("Notes")).toBeInTheDocument();
  });

  it("on the phone shell the preview is the bottom bar, and the top bar is not drawn", () => {
    render(<NavigationSetting />);
    expect(phoneSlots()).toHaveLength(1);
    expect(desktopBar()).toBeNull();
  });

  it("the phone preview holds only what the phone's bar holds, so nothing runs past its edge", async () => {
    await storeLayout({ order: ["tasks", "graph", "review", "reading", "website"], phone: 1 });
    render(<NavigationSetting />);
    expect([...document.querySelectorAll<HTMLElement>(".nav-bar-preview > li")].map((li) => li.dataset.destination))
      .toEqual(["notes", "capture", "tasks", "more"]);
  });

  it("clicking the desktop preview opens nothing and lights nothing", () => {
    setShell("desktop");
    const pushState = vi.spyOn(window.history, "pushState");
    render(<NavigationSetting />);
    for (const button of desktopBar()!.querySelectorAll("button")) fireEvent.click(button);
    fireEvent.contextMenu(desktopBar()!.querySelector('[data-destination="graph"]')!);
    expect(pushState).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(desktopBar()!.querySelector("[aria-current]")).toBeNull();
    expect(desktopBar()).toHaveAttribute("aria-hidden", "true");
    expect(desktopBar()).toHaveAttribute("inert");
  });

  it("the desktop list never says 「電腦才顯示」", async () => {
    setShell("desktop");
    await storeLayout({ order: ["tasks", "graph", "review", "reading", "website"], phone: 1 });
    render(<NavigationSetting />);
    expect(screen.queryByText("Computer only")).toBeNull();
  });

  it("entries folded into 「更多 ▾」 are marked, and the list agrees with the preview", async () => {
    setShell("desktop");
    barWidth(550);
    await storeLayout({ order: ["tasks", "graph", "review", "reading", "website"], phone: 1 });
    render(<NavigationSetting />);
    await waitFor(() => expect(marked()).toEqual(["reading", "website"]));
    // Preview: the entries it draws, then 更多 ▾ — the pinned ones missing from it are the marked rows.
    expect(barIds()).toEqual(["notes", "tasks", "graph", "review"]);
    expect(desktopBar()!.querySelector(".topbar-more-btn")).not.toBeNull();
    const inBar = new Set(barIds());
    const pinnedRows = listIds().filter((id) => id !== "notes" && id !== "more");
    expect(pinnedRows.filter((id) => !inBar.has(id))).toEqual(marked());
    // 更多 is the list's last row, where the bar has it.
    expect(listIds().at(-1)).toBe("more");
  });

  it("with room for everything and nothing left out, the bar has no 更多 and neither does the list", async () => {
    setShell("desktop");
    await storeLayout({ order: ["tasks", "graph", "timeline", "review", "reading", "website"], phone: 1 });
    render(<NavigationSetting />);
    expect(desktopBar()!.querySelector(".topbar-more-btn")).toBeNull();
    expect(rowOf("more")).toBeNull();
    expect(marked()).toEqual([]);
  });

  it("the phone's ＋ is not a desktop row and the phone-only 更多 position is not used", async () => {
    setShell("desktop");
    render(<NavigationSetting />);
    expect(listIds()).not.toContain("capture");
    expect(listIds()[0]).toBe("notes");
  });
});
