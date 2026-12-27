// Words shared in the address (`/?capture=1&title=&text=`) must outlive a reload until the capture box has them
// (a page whose files did not arrive reloads itself), must not be put in the box twice, and must not outlive a
// sign-out. "A reload" here is reading the arrival again from the cleaned address, as a new page does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

// A browser whose store is full: the draft does not land.
const full = vi.hoisted(() => ({ draft: false }));
vi.mock("../lib/prefs", async (original) => {
  const prefs = await original<typeof import("../lib/prefs")>();
  return { ...prefs, setPref: (...args: Parameters<typeof prefs.setPref>) => !(full.draft && args[0] === prefs.PREFS.quickCaptureDraft) && prefs.setPref(...args) };
});
vi.mock("../lib/auth-client", async (original) => ({
  ...await original<typeof import("../lib/auth-client")>(),
  authClient: { signOut: async () => ({ data: null, error: null }) },
}));

import QuickCapture from "../modules/capture/QuickCapture";
import { captureProps } from "./helpers/captureProps";
import { bindAccountStorage, forgetVerifiedAccount, rememberVerifiedAccount } from "../lib/accountStorage";
import { getApiBase } from "../lib/api";
import { resetAppState } from "../lib/appStore";
import { consumeCaptureArrival } from "../lib/captureArrival";
import { PREFS, getPref, removePref } from "../lib/prefs";
import { watchShares } from "../lib/share/shareArrivals";
import { parseSharePayload, type RawShare } from "../lib/share/sharePayload";
import { pageLifecycle, signOutOfAccount } from "../lib/signOut";

const WORDS = "Title\nshared words";
const visit = (search: string) => window.history.replaceState(null, "", `/${search}`);
const arrive = () => { visit("?capture=1&title=Title&text=shared%20words"); return consumeCaptureArrival(); };
// What the workspace hands the box from the address's share, on a page signed in as "share-user".
async function handedToBox(share: RawShare | null): Promise<string | null> {
  let handed: string | null = null;
  const stop = watchShares(share, () => false, (next) => { handed = typeof next === "function" ? handed : next.draft; });
  await new Promise((done) => setTimeout(done, 20));
  stop();
  return handed;
}
const box = (share: RawShare | null) =>
  render(<QuickCapture {...captureProps()} share={share ? { ...parseSharePayload(share), id: 1 } : null} initialDraft="" />);

// Bound again each time: the sign-out test leaves the page without an account.
beforeEach(() => { full.draft = false; bindAccountStorage("share-user", "https://onden.example/"); sessionStorage.clear(); resetAppState(); removePref(PREFS.quickCaptureDraft); });
afterEach(() => { visit(""); vi.restoreAllMocks(); });

describe("words shared in the address", () => {
  it("are still there after a reload before the box has them, again and again", () => {
    const first = arrive();
    expect(window.location.search).toBe("");
    expect(consumeCaptureArrival()).toEqual(first);
    expect(consumeCaptureArrival()).toEqual(first);
  });

  it("are not lost to the bare ?capture=1 the reload or a POSTed share may land on", () => {
    const first = arrive();
    visit("?capture=1");
    expect(consumeCaptureArrival()).toEqual(first);
  });

  it("once in the box, stay in its draft and are not put there a second time", async () => {
    const view = box(arrive().share);
    await waitFor(() => expect(getPref(PREFS.quickCaptureDraft)).toBe(WORDS));
    view.unmount();
    const reloaded = consumeCaptureArrival();
    expect(reloaded).toEqual({ share: null, open: false });
    box(reloaded.share);
    expect(screen.getByRole("textbox")).toHaveValue(WORDS);
  });

  it("are still kept when the box could not store its draft", async () => {
    const first = arrive();
    full.draft = true;
    box(first.share);
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue(WORDS));
    expect(consumeCaptureArrival()).toEqual(first);
  });

  it("that are only blank space are not kept to open the box again on every reload", () => {
    visit("?capture=1&text=%20");
    expect(consumeCaptureArrival()).toEqual({ share: null, open: true });
    expect(consumeCaptureArrival()).toEqual({ share: null, open: false });
  });

  // The session expired (or was revoked) before the box had the words: no sign-out ever ran.
  it.each([["after a reload", true], ["on the same page", false]])("are not shown to another account that signs in %s", async (_when, reload) => {
    rememberVerifiedAccount("someone-else", getApiBase());
    const first = arrive();
    await forgetVerifiedAccount();
    expect(await handedToBox((reload ? consumeCaptureArrival() : first).share)).toBeNull();
    expect(consumeCaptureArrival()).toEqual({ share: null, open: false });
  });

  it("are still there when the same person signs in again", async () => {
    rememberVerifiedAccount("share-user", getApiBase());
    arrive();
    await forgetVerifiedAccount();
    expect(await handedToBox(consumeCaptureArrival().share)).toBe(WORDS);
  });

  it("shared while nobody was signed in belong to the first account that gets them", async () => {
    await forgetVerifiedAccount();
    expect(await handedToBox(arrive().share)).toBe(WORDS);
    expect(consumeCaptureArrival().share).toMatchObject({ account: "share-user" });
  });

  it("do not outlive a sign-out", async () => {
    arrive();
    vi.spyOn(pageLifecycle, "reload").mockImplementation(() => {});
    await signOutOfAccount({ afterRevocation: true });
    expect(consumeCaptureArrival()).toEqual({ share: null, open: false });
  });
});
