// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

// AppTopbar reads the session for the user chip; stub it so the component
// mounts without a real auth round-trip.
vi.mock("../lib/auth-client", () => ({
  authClient: {
    useSession: () => ({ data: userSession.current }),
    signOut: vi.fn(),
  },
}));

vi.mock("../lib/accountStorage", async (original) => ({ ...await original<typeof import("../lib/accountStorage")>(), boundAccountId: () => "u1" }));
const userSession = vi.hoisted(() => ({ current: null as null | { user: { id: string; name: string; email: string } } }));
import AppTopbar from "../components/AppTopbar";
import { resetAppState } from "../lib/appStore";
import { noWorkspaceData } from "../lib/api";

function renderTopbar(overrides: Partial<Parameters<typeof AppTopbar>[0]> = {}) {
  resetAppState({ data: { ...noWorkspaceData }, online: true });
  const onOpenPalette = vi.fn();
  render(
    <AppTopbar
      mode="notes"
      setMode={vi.fn()}
      onOpenModule={vi.fn()} onOpenFeature={vi.fn()}
      onOpenPalette={onOpenPalette}
      onOpenMembers={vi.fn()}
      onOpenSettings={vi.fn()}
      {...overrides}
    />,
  );
  return { onOpenPalette };
}

describe("AppTopbar persistent search", () => {
  beforeEach(() => { localStorage.clear(); userSession.current = { user: { id: "u1", name: "Andy", email: "a@example.com" } }; });

  it("on a desktop the palette button is the only search", () => {
    renderTopbar();
    expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Command palette" })).toHaveLength(1);
  });

  it("keeps the desktop command palette reachable through its persistent button", () => {
    const { onOpenPalette } = renderTopbar();
    const btn = screen.getByRole("button", { name: "Command palette" });
    expect(btn).toHaveClass("topbar-desktop-only");
    fireEvent.click(btn);
    expect(onOpenPalette).toHaveBeenCalledTimes(1);
  });

  it("ends with the gear, after the avatar and the layout switch", () => {
    renderTopbar();
    const right = document.querySelector(".app-topbar-right")!;
    expect(right.querySelector(".user-menu-wrap")!.nextElementSibling).toBe(right.querySelector(".topbar-pane-switch"));
    expect(right.lastElementChild).toBe(screen.getByRole("button", { name: "Settings" }));
  });
});
