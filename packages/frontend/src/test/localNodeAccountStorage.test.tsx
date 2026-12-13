// The account of one of the owner's devices (lib/hostCapabilities.ts "localNode"; docs/architecture/proposals/local-node-account-mode-2026-12-07.md §6.2):
// the page's own storage is keyed by the owner's SERVER, not by the page's address (every account in this browser asks the same backend); what the trial
// kept under the page's address is carried over once; signing out deletes nothing and keeps the page signed out until the person signs in; the account
// menu shows the server's person and address, and offers to send what is not sent before signing out.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const HUB = "https://onden.example.ts.net";
const PAGE = "https://onden.example.app/browser";

beforeEach(() => { vi.resetModules(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.doUnmock("../lib/data"); vi.doUnmock("../lib/accountSession"); vi.doUnmock("../components/ConfirmDialog"); vi.doUnmock("../lib/signOut"); });

/** A fresh page: its kind declared as `kind` (the hub's address for a device), then the account module as the app loads it. */
async function page(kind: "server" | "localNode") {
  const host = await import("../lib/hostCapabilities");
  if (kind === "localNode") host.declareHost("localNode", HUB);
  return import("../lib/accountStorage");
}

describe("a device's account storage", () => {
  it("is keyed by the server it joined, not by the page: the same person on the same server is the same storage, another person another", async () => {
    let account = await page("localNode");
    expect(account.bindAccountStorage("u1", PAGE)).toBe(true);
    const key = account.accountStorageKey("onden.prefs");
    expect(key).toContain("onden.example.ts.net");
    expect(key).not.toContain("onden.example.app");
    // every request of this page names the page's address: it matches the account all the same (lib/api.ts refuses one that does not)
    expect(account.matchesAccountStorageServer(PAGE)).toBe(true);
    vi.resetModules();
    account = await page("localNode");
    expect(account.bindAccountStorage("u2", PAGE)).toBe(true);
    expect(account.accountStorageKey("onden.prefs")).not.toBe(key);
  });

  it("control: a page with a server keys by its own address, as before", async () => {
    const account = await page("server");
    account.bindAccountStorage("u1", PAGE);
    expect(account.accountStorageKey("onden.prefs")).toContain("onden.example.app");
  });

  it("carries over once what the trial kept under the page's address, never over something already there, and leaves the old keys", async () => {
    let account = await page("server");
    account.bindAccountStorage("u1", PAGE);
    localStorage.setItem(account.accountStorageKey("onden.prefs"), "trial prefs");
    localStorage.setItem(account.accountStorageKey("onden.conflicts"), "trial conflicts");
    const oldPrefs = account.accountStorageKey("onden.prefs");
    vi.resetModules();
    account = await page("localNode");
    account.bindAccountStorage("u1", PAGE);
    expect(localStorage.getItem(account.accountStorageKey("onden.prefs"))).toBe("trial prefs");
    expect(localStorage.getItem(account.accountStorageKey("onden.conflicts"))).toBe("trial conflicts");
    expect(localStorage.getItem(oldPrefs)).toBe("trial prefs");
    localStorage.setItem(account.accountStorageKey("onden.prefs"), "device prefs");
    localStorage.setItem(oldPrefs, "changed on the trial later");
    vi.resetModules();
    account = await page("localNode");
    account.bindAccountStorage("u1", PAGE);
    expect(localStorage.getItem(account.accountStorageKey("onden.prefs"))).toBe("device prefs");
  });

  it("the account an offline start may open is the server's too", async () => {
    const account = await page("localNode");
    account.rememberVerifiedAccount("u1", PAGE);
    expect(account.verifiedAccountFor(PAGE)).toBe("u1");
    vi.resetModules();
    const other = await page("server");
    expect(other.verifiedAccountFor(PAGE)).toBeNull();
  });

  it("signing out is kept for this server until the person signs in; a page with a server never reads it", async () => {
    let account = await page("localNode");
    expect(account.deviceSignedOut()).toBe(false);
    account.markDeviceSignedOut();
    vi.resetModules();
    account = await page("localNode");
    expect(account.deviceSignedOut()).toBe(true);
    vi.resetModules();
    const server = await page("server");
    server.markDeviceSignedOut();
    expect(server.deviceSignedOut()).toBe(false);
    account.forgetDeviceSignedOut();
    expect(account.deviceSignedOut()).toBe(false);
  });
});

describe("a device's account menu", () => {
  async function panel(unsent: number) {
    const signOutOfAccount = vi.fn(async () => {});
    const syncNow = vi.fn(async () => ({ done: true }));
    const confirmDialog = vi.fn(async () => true);
    vi.doMock("../lib/accountSession", () => ({ useAccountSession: () => ({ user: { id: "u1", name: "我", email: "me@this-browser.onden" } }) }));
    vi.doMock("../lib/signOut", () => ({ signOutOfAccount }));
    vi.doMock("../components/ConfirmDialog", () => ({ confirmDialog }));
    vi.doMock("../lib/data", async (original) => ({
      ...await original<typeof import("../lib/data")>(),
      useDeviceSendState: () => ({ sync: { standing: "synced", lastSyncAt: null, refusal: null, nextTryAt: null, stuckOn: null, unsent }, askedAt: 1, wroteAt: null, unsentSince: null }),
      peerPairing: { syncNow },
      reads: { people: { actors: async () => [{ id: "a1", name: "王小明" }, { id: "a2", name: "別人" }] } },
    }));
    const host = await import("../lib/hostCapabilities");
    host.declareHost("localNode", HUB);
    const { setAppState } = await import("../lib/appStore");
    setAppState((s) => ({ data: { ...s.data, actor_id: "a1" } }));
    const { default: AccountPanel } = await import("../components/AccountPanel");
    render(<AccountPanel onBusyChange={() => {}} />);
    return { signOutOfAccount, syncNow, confirmDialog };
  }

  it("shows the server's person and the server's address, not this browser's own sign-in", async () => {
    await panel(0);
    expect(await screen.findByText("王小明")).toBeTruthy();
    expect(screen.getByText("Your account on onden.example.ts.net")).toBeTruthy();
    expect(screen.queryByText("me@this-browser.onden")).toBeNull();
  });

  it("with changes not sent, signing out says how many and sends them first; nothing sent and nothing asked when all is sent", async () => {
    const user = userEvent.setup();
    const first = await panel(3);
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(first.signOutOfAccount).toHaveBeenCalled());
    expect(first.confirmDialog).toHaveBeenCalledWith(expect.stringContaining("3 changes made here are not on your server yet"), expect.anything());
    expect(first.syncNow).toHaveBeenCalled();
    cleanup();
    vi.resetModules();
    const second = await panel(0);
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(second.signOutOfAccount).toHaveBeenCalled());
    expect(second.confirmDialog).not.toHaveBeenCalled();
    expect(second.syncNow).not.toHaveBeenCalled();
  });

  it("asked and declined: neither syncs nor signs out", async () => {
    const user = userEvent.setup();
    const declined = await panel(2);
    declined.confirmDialog.mockResolvedValue(false);
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(declined.confirmDialog).toHaveBeenCalled());
    expect(declined.syncNow).not.toHaveBeenCalled();
    expect(declined.signOutOfAccount).not.toHaveBeenCalled();
  });
});
