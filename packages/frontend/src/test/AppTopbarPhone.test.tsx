// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, cleanup, fireEvent } from "@testing-library/react";
import AppTopbar from "../components/AppTopbar";
import MobileNav from "../components/MobileNav";
import { resetAppState } from "../lib/appStore";
import { noWorkspaceData } from "../lib/api";
import { setPending } from "../lib/data/syncStatus";
import { clearPhoneLayout, setPhoneLayout } from "./phoneMedia";

// Sync trouble (offline / waiting to sync) has no standing dot: a computer badges the avatar, a phone, which has
// no top bar, puts a dot on 更多 and says the save line in its first row. Both carry an accessible label.

vi.mock("../lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: { user: { id: "u1", name: "Andy", email: "a@example.com" } } }), signOut: vi.fn() },
}));
vi.mock("../lib/accountStorage", async (original) => ({ ...await original<typeof import("../lib/accountStorage")>(), boundAccountId: () => "u1" }));
vi.mock("../lib/localDb", () => ({ getPendingWrites: vi.fn(async () => []) }));

function renderTopbar(online = true) {
  resetAppState({ data: { ...noWorkspaceData }, online });
  return render(
    <AppTopbar mode="notes" setMode={vi.fn()} onOpenModule={vi.fn()} onOpenFeature={vi.fn()} onOpenPalette={vi.fn()}
      onOpenMembers={vi.fn()} onOpenSettings={vi.fn()} />,
  );
}

const openSettings = vi.fn();
function renderPhoneBar(online = true) {
  resetAppState({ data: { ...noWorkspaceData }, online });
  return render(<MobileNav mode="notes" setMode={vi.fn()} onCapture={vi.fn()} onOpenFeature={vi.fn()}
    account={{ onOpenSettings: openSettings, onOpenMembers: vi.fn() }} />);
}
const more = () => screen.getByRole("button", { name: /^More/ });

describe("the phone's 更多", () => {
  beforeEach(() => { setPending(0); setPhoneLayout(true); openSettings.mockReset(); });
  afterEach(() => { cleanup(); clearPhoneLayout(); setPending(0); });

  it("has no dot while online and synced", () => {
    const { container } = renderPhoneBar();
    expect(more()).toHaveAccessibleName("More");
    expect(container.querySelector(".mobile-nav-trouble")).toBeNull();
  });

  it("offline or waiting: a dot, and the button says why", () => {
    const { container } = renderPhoneBar(false);
    expect(more()).toHaveAccessibleName("More — Can't reach your server. This device only connects to it.");
    expect(container.querySelector(".mobile-nav-trouble")).not.toBeNull();
    act(() => setPending(2));
    expect(more().getAttribute("aria-label")).toContain("2 changes will sync on reconnect");
  });

  it("its first row is who you are and the save line; it opens the account sheet", async () => {
    renderPhoneBar();
    fireEvent.click(more());
    const who = screen.getByRole("button", { name: /Andy.*Connected/ });
    fireEvent.click(who);
    const dialog = await screen.findByRole("dialog", { name: "Account" });
    expect(dialog.querySelector(".ui-sheet-handle")).not.toBeNull();
  });

  it("Settings is at the right of that row", () => {
    renderPhoneBar();
    fireEvent.click(more());
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(openSettings).toHaveBeenCalledTimes(1);
  });
});

describe("AppTopbar on desktop", () => {
  beforeEach(() => { setPending(0); setPhoneLayout(false); });
  afterEach(() => { cleanup(); clearPhoneLayout(); setPending(0); });

  it("has the same avatar badge as the phone and no standing connection dot; Settings is the bar's last item", () => {
    const { container } = renderTopbar();
    expect(container.querySelector(".status-dot")).toBeNull();
    expect(container.querySelector(".app-topbar-right")?.lastElementChild).toBe(screen.getByRole("button", { name: "Settings" }));
    expect(container.querySelector(".user-badge")).toBeNull();
    act(() => setPending(2));
    expect(container.querySelector(".user-avatar")).toContainElement(screen.getByRole("img", { name: "2 changes waiting to sync" }));
  });

  it("offline: the avatar says so", () => {
    renderTopbar(false);
    expect(screen.getByRole("img", { name: "Can't reach your server. This device only connects to it." })).toHaveClass("user-badge--offline");
  });
});
