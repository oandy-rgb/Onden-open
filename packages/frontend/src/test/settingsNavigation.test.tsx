// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// The widgets that load from the server are stand-ins: this file is about the
// settings shell (the list, search, titles).
// The account row reads the session; the real better-auth store cleans up a
// second after its last subscriber leaves, after this file and its window are gone.
vi.mock("../lib/auth-client", () => ({ authClient: { useSession: () => ({ data: null }) } }));
vi.mock("../settings/spacesAndMembers", () => ({ default: () => <div>spaces widget</div> }));
vi.mock("../settings/ModulesSetting", () => ({ default: () => <div>modules widget</div> }));

import SettingsModal from "../settings/SettingsModal";
import { resetAppState, setAppState } from "../lib/appStore";
import { matchShortcut, resetShortcuts, shortcutById } from "../lib/shortcuts";
import { peerPairing } from "../lib/data";
import { openSteps } from "./helpers/openStep";

function open(online = true) {
  render(<SettingsModal online={online} onClose={vi.fn()} onImportDone={vi.fn()} onConnect={vi.fn()} />);
  return userEvent.setup();
}

beforeEach(() => { localStorage.clear(); resetShortcuts(); resetAppState(); });

function withModules(modules: string[]) {
  setAppState((s) => ({ data: { ...s.data, actor_role: "admin", actor_is_owner: true, workspace: { ...s.data.workspace, modules } } }));
}

/** 書寫, then its 「鍵盤快捷鍵」 row. */
async function openShortcuts(user: ReturnType<typeof userEvent.setup>) {
  await user.click(row("notes"));
  await user.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
}

/** The list's rows by tab id, in the blocks the list draws. */
const blocks = () => Array.from(document.querySelectorAll<HTMLElement>(".settings-sidebar [data-block]"))
  .map((block) => Array.from(block.querySelectorAll<HTMLElement>("[data-tab]")).map((row) => row.dataset.tab));
const row = (tab: string) => document.querySelector<HTMLElement>(`.settings-sidebar [data-tab="${tab}"]`)!;

describe("settings shell", () => {
  it("switching tabs leaves none of the previous tab's rows behind", async () => {
    // Appearance groups theme.* · note.* · theme.reduce_motion: the theme
    // prefix comes back, and two sections under one React key stayed on
    // screen after leaving the tab (seen on 伺服器 2026-10-26).
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const user = open();
    for (let i = 0; i < 3; i++) {
      await user.click(row("appearance"));
      expect(screen.getAllByRole("radiogroup", { name: "Theme" })).toHaveLength(1);
      await user.click(row("account"));
      expect(screen.queryByRole("radiogroup", { name: "Theme" })).toBeNull();
    }
    expect(err.mock.calls.filter((c) => String(c[0]).includes("same key"))).toEqual([]);
    err.mockRestore();
  });

  it("lists ten pages in four unnamed blocks, with no danger zone and no group names", () => {
    open();
    expect(blocks()).toEqual([
      ["account"],
      ["appearance", "notes", "language"],
      ["spaces", "ai", "modules"],
      ["data", "about"],
    ]);
    for (const old of ["This device", "Your account", "Workspace", "Features", "Data & system", "Danger zone"]) {
      expect(screen.queryByRole("group", { name: old })).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "Danger zone" })).toBeNull();
    expect(screen.queryByText(/other devices and people are not affected/i)).toBeNull();
    expect(screen.queryByText(/shared by everyone in this workspace/i)).toBeNull();
    // No collapsing on the desktop: every row showing.
    expect(document.querySelector(".settings-nav-group [aria-expanded]")).toBeNull();
  });

  it("search finds settings across pages by label, keyword and option, every one of them", async () => {
    const user = open();
    const search = screen.getByRole("searchbox", { name: "Search settings…" });
    await user.type(search, "dark");
    expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "成員");
    expect(screen.getByText("spaces widget")).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "sqlite");
    openSteps();
    expect(screen.getByRole("group", { name: "Download this device's copy" })).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "no such setting");
    expect(screen.getByText(/no settings match/i)).toBeInTheDocument();
  });

  it("a search for 我的裝置 finds the list on a server's page, nothing in a desktop app without the join screen (the feature switched off), and the join screen where it is there", async () => {
    withModules([]);
    // a server's page (no desktop shell) has the list whatever the switch says (the server is its first row), and asks the join screen nothing
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).includes("/api/peer/hub")
      ? new Response("404 Not Found", { status: 404 })
      : Promise.reject(new TypeError("Failed to fetch")));
    vi.stubGlobal("fetch", fetchMock);
    let user = open();
    await user.type(screen.getByRole("searchbox", { name: "Search settings…" }), "我的裝置");
    expect(document.querySelector('[data-setting-id="data.my_devices"]')).not.toBeNull();
    expect(document.querySelector('[data-setting-id="data.join_devices"]')).toBeNull();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/peer/hub"))).toBe(false);
    cleanup();
    // the desktop shell with the switch off: its backend answers the plain 404 of a route that is not there
    vi.stubGlobal("ondenDesktop", { version: 1 });
    user = open();
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/peer/hub"))).toBe(true));
    await user.type(screen.getByRole("searchbox", { name: "Search settings…" }), "我的裝置");
    expect(screen.getByText(/no settings match/i)).toBeInTheDocument();
    expect(document.querySelector('[data-setting-id="data.join_devices"]')).toBeNull();
    cleanup();
    // positive control: the same search where the server has the join screen lists the row
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ state: "none" }), { status: 200, headers: { "content-type": "application/json" } })));
    await peerPairing.hubState();
    const again = open();
    await again.type(screen.getByRole("searchbox", { name: "Search settings…" }), "我的裝置");
    // Whether 「沒有符合」 shows next to a found row is the stylesheet's (test/settingsSearchEmpty.test.tsx).
    expect(document.querySelector('[data-setting-id="data.join_devices"]')).not.toBeNull();
  });

  it("a signed-in viewer who is not the owner opens Settings without asking /api/peer/devices or /api/peer/hub, in the browser and in the desktop shell", async () => {
    setAppState((s) => ({ data: { ...s.data, actor_role: "member", actor_is_owner: false } }));
    const peerCalls = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/peer/")) peerCalls(String(input));
      return new Response(JSON.stringify({ state: "none", devices: [] }), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    for (const shell of [false, true]) {
      if (shell) vi.stubGlobal("ondenDesktop", { version: 1 });
      const user = open();
      await user.type(screen.getByRole("searchbox", { name: "Search settings…" }), "我的裝置");
      // let any effect-started request go out before looking
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(peerCalls).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("a search result's page name opens that page", async () => {
    const user = open();
    await user.type(screen.getByRole("searchbox", { name: "Search settings…" }), "text size");
    const results = document.querySelector<HTMLElement>(".settings-content")!;
    await user.click(within(results).getByRole("button", { name: "Writing" }));
    expect(screen.getByRole("searchbox", { name: "Search settings…" })).toHaveValue("");
    expect(screen.getByRole("slider", { name: "Text size" })).toBeInTheDocument();
  });

  it("shows the backend URL on the Account page, connected or not: nothing is folded away", async () => {
    for (const online of [true, false]) {
      const user = open(online);
      await user.click(row("account"));
      openSteps();
      expect(screen.getByRole("textbox", { name: "Server address" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /advanced settings/i })).toBeNull();
      cleanup();
    }
  });

  it("offline, the Account page says the device can't reach the server, and the empty URL field shows this site", async () => {
    let user = open(true);
    await user.click(row("account"));
    expect(screen.queryByText(/can't reach the server/)).toBeNull();
    cleanup();
    user = open(false);
    await user.click(row("account"));
    expect(screen.getByText(/This device can't reach the server/)).toBeInTheDocument();
    openSteps();
    expect(screen.getByRole("textbox", { name: "Server address" })).toHaveAttribute("placeholder", window.location.origin);
  });

  it("opens an imported feature's page from the Features row's list, not from the settings list", async () => {
    withModules(["rss"]);
    const user = open();
    // The list has no second 「功能」 group and no feature rows of its own.
    expect(within(row("modules")).queryByText("Reading")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reading" })).toBeNull();
    await user.click(row("modules"));
    expect(screen.getByText("modules widget")).toBeInTheDocument();
  });

  it("the toolbar and the shortcuts are steps of 書寫, one row each; the pen is a section of it", async () => {
    const user = open();
    await user.click(row("notes"));
    expect(screen.getByRole("switch", { name: "Turn a held stroke into a shape" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Editor toolbar" })).toBeInTheDocument();
    await openShortcuts(user);
    expect(screen.getByRole("button", { name: "Change “Focus search”" })).toBeInTheDocument();
  });

  it("changes a shortcut on this device, refuses one that is taken, and resets it", async () => {
    const user = open();
    await openShortcuts(user);
    await user.click(screen.getByRole("button", { name: "Change “Focus search”" }));
    expect(screen.getByText("Press keys…")).toBeInTheDocument();
    // ⌘K is the command palette's: refused, and the shortcut stays as it was.
    await user.keyboard("{Control>}k{/Control}");
    expect(screen.getByRole("alert")).toHaveTextContent(/already “Open command palette”/);
    expect(shortcutById("focus-search")!.chord).toBe("$mod+f");
    // ⌘B is bold in the editor, `c` picks the card tool on a board: refused too.
    await user.keyboard("{Control>}b{/Control}");
    expect(screen.getByRole("alert")).toHaveTextContent(/text editor's own key/);
    await user.keyboard("c");
    expect(screen.getByRole("alert")).toHaveTextContent(/picks a whiteboard tool/);
    expect(shortcutById("focus-search")!.chord).toBe("$mod+f");
    await user.keyboard("{Control>}{Shift>}f{/Shift}{/Control}");
    expect(shortcutById("focus-search")!.chord).toBe("$mod+shift+f");
    const press = (init: KeyboardEventInit & { code: string }) => matchShortcut(new KeyboardEvent("keydown", init))?.id;
    expect(press({ code: "KeyF", key: "F", ctrlKey: true, shiftKey: true })).toBe("focus-search");
    expect(press({ code: "KeyF", key: "f", ctrlKey: true })).toBeUndefined();
    expect(JSON.parse(localStorage.getItem("onden.shortcuts")!)).toEqual({ "focus-search": "$mod+shift+f" });
    await user.click(screen.getByRole("button", { name: "Reset “Focus search”" }));
    expect(shortcutById("focus-search")!.chord).toBe("$mod+f");
    expect(localStorage.getItem("onden.shortcuts")).toBeNull();
  });

  it("Escape cancels recording without closing settings or changing the shortcut", async () => {
    const user = open();
    await openShortcuts(user);
    await user.click(screen.getByRole("button", { name: "Change “Save draft”" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Press keys…")).toBeNull();
    expect(screen.getByRole("button", { name: "Change “Save draft”" })).toBeInTheDocument();
    expect(shortcutById("save-draft")!.chord).toBe("$mod+s");
  });

  it("there is no danger zone page: replacing this device's copy closes the Data page, in red", async () => {
    const user = open();
    await user.click(row("data"));
    // No trash to empty: deleted notes stay, and come back from History.
    expect(screen.queryByText("Empty the trash")).toBeNull();
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".settings-content [data-setting-id]"));
    const last = rows.at(-1)!;
    expect(last).toHaveAttribute("data-setting-id", "data.backup_restore");
    expect(last).toHaveClass("settings-setting--danger");
    openSteps();
    expect(within(last).getByRole("group", { name: "Restore this device's copy" })).toBeInTheDocument();
  });
});
