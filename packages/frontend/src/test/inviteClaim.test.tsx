import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));

import { api, ApiError } from "../lib/api";
import { captureInviteFromUrl, forgetInviteToken, inviteRequestHeaders, pendingInviteToken } from "../lib/invite";
import InviteClaimGate from "../components/InviteClaimGate";
import * as pageUrl from "../lib/pageUrl";

// D110: the one-time invite link. `#invite=` (or `?invite=`, links made earlier) is
// read once at boot and kept for the tab; after sign-in the claim runs BEFORE the workspace mounts, and a
// refused link says why.

const apiMock = vi.mocked(api);
// The gate loads lib/data on demand; with several vitest workers busy the first
// import outlasts findBy*'s default 1 s.
const SLOW_IMPORT = { timeout: 15_000 };

describe("invite link capture", () => {
  beforeEach(() => { forgetInviteToken(); window.history.replaceState(null, "", "/"); });

  it("reads ?invite= once, keeps it for the tab, and strips it from the address", () => {
    window.history.replaceState(null, "", "/?invite=ondi_abc&view=notes#x");
    expect(captureInviteFromUrl()).toBe("ondi_abc");
    expect(window.location.search).toBe("?view=notes");
    expect(window.location.hash).toBe("#x");
    expect(pendingInviteToken()).toBe("ondi_abc");
    expect(inviteRequestHeaders()).toEqual({ "X-Onden-Invite": "ondi_abc" });
    forgetInviteToken();
    expect(pendingInviteToken()).toBeNull();
    expect(inviteRequestHeaders()).toEqual({});
  });

  it("reads the invite from the part of the link the server never gets, and strips it", () => {
    // The shape the server makes (backend services/actors.ts): the query only makes the browser load the page afresh.
    window.history.replaceState(null, "", "/?join#invite=ondi_frag");
    expect(captureInviteFromUrl()).toBe("ondi_frag");
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/");
    expect(inviteRequestHeaders()).toEqual({ "X-Onden-Invite": "ondi_frag" });
  });

  it.each([["http://onden.local", false], ["https://onden.example", true]])("on %s the invite cookie is SameSite=Lax and Secure=%s", (origin, secure) => {
    vi.spyOn(pageUrl, "pageOrigin").mockReturnValue(origin);
    const written: string[] = [];
    vi.spyOn(document, "cookie", "set").mockImplementation((value: string) => { written.push(value); });
    window.history.replaceState(null, "", "/?join#invite=ondi_cookie");
    captureInviteFromUrl();
    forgetInviteToken();
    expect(written).toHaveLength(2); // set, then removed
    for (const cookie of written) {
      expect(cookie).toContain("SameSite=Lax");
      expect(cookie.includes("; Secure")).toBe(secure);
    }
    vi.restoreAllMocks();
  });

  it("recovers the invite from its cookie after an OAuth callback reload", () => {
    document.cookie = "onden_invite=ondi_oauth; path=/";
    expect(pendingInviteToken()).toBe("ondi_oauth");
    expect(inviteRequestHeaders()).toEqual({ "X-Onden-Invite": "ondi_oauth" });
    forgetInviteToken();
  });
});

describe("InviteClaimGate", () => {
  beforeEach(() => { apiMock.mockReset(); forgetInviteToken(); window.history.replaceState(null, "", "/"); });

  it("with no invite pending, shows the workspace at once and sends nothing", () => {
    render(<InviteClaimGate><p>workspace</p></InviteClaimGate>);
    expect(screen.getByText("workspace")).toBeInTheDocument();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("claims first, then mounts the workspace and forgets the token", async () => {
    window.history.replaceState(null, "", "/?invite=ondi_ok");
    captureInviteFromUrl();
    let resolve!: (v: unknown) => void;
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      expect(path).toBe("/api/invites/claim");
      expect(JSON.parse(String(init?.body))).toEqual({ token: "ondi_ok" });
      return new Promise((r) => { resolve = r; });
    });
    render(<InviteClaimGate><p>workspace</p></InviteClaimGate>);
    expect(screen.queryByText("workspace")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Accepting the invite…");
    // The gate loads lib/data on demand; the first import in a test run is slow.
    await waitFor(() => expect(resolve).toBeTypeOf("function"), { timeout: 15_000 });
    resolve({ actor: { id: "bob" } });
    expect(await screen.findByText("workspace", {}, SLOW_IMPORT)).toBeInTheDocument();
    expect(pendingInviteToken()).toBeNull();
  }, 30_000);

  it("an expired link says so; continuing without it opens the workspace", async () => {
    window.history.replaceState(null, "", "/?invite=ondi_old");
    captureInviteFromUrl();
    apiMock.mockRejectedValue(new ApiError(410, JSON.stringify({ error: "invite_expired" })));
    render(<InviteClaimGate><p>workspace</p></InviteClaimGate>);
    expect(await screen.findByRole("alert", {}, SLOW_IMPORT)).toHaveTextContent("This invite link expired — ask the owner for a new one.");
    expect(screen.queryByText("workspace")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue without the invite" }));
    expect(screen.getByText("workspace")).toBeInTheDocument();
    expect(pendingInviteToken()).toBeNull();
  }, 30_000);
});
