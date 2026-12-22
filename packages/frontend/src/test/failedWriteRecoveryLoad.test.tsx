import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";

// The cards of the recovery panel are a lazy file. When it cannot be loaded (the preload failed, then the connection
// went) a refused write must still be heard, and the person must be able to load the cards again.
const cardsFile = vi.hoisted(() => ({ available: false }));
// lazyWithReload loads the file together with the dictionaries, in one try: either one failing is a failed load.
vi.mock("../lib/i18n", async (original) => {
  const actual = await original<typeof import("../lib/i18n")>();
  return { ...actual, dictionariesReady: () => cardsFile.available ? actual.dictionariesReady() : Promise.reject(new Error("Failed to fetch dynamically imported module: /_astro/FailedWriteRecoveryCards.js")) };
});
vi.mock("../lib/localDb", () => ({
  upsertNode: vi.fn(), applySync: vi.fn(async delta => delta), getWatermark: async () => ({}),
  addPendingWrite: vi.fn(), getPendingWrites: vi.fn(async () => []), clearPendingWrite: vi.fn(),
  catchUpWithOtherTabs: vi.fn(async () => {}), getRejectedWrites: vi.fn(async () => []),
  dismissRejectedWrite: vi.fn(async () => {}), storeRejectedWrite: vi.fn(), rejectPendingWrite: vi.fn(),
}));

import FailedWriteRecovery from "../components/FailedWriteRecovery";
import { OFFLINE_QUEUE_FAILED_EVENT } from "../lib/data/writeQueue";
import { bindAccountStorage } from "../lib/accountStorage";

bindAccountStorage("u", "");

describe("FailedWriteRecovery when its cards file is missing", () => {
  beforeEach(() => { cleanup(); localStorage.clear(); cardsFile.available = false; vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(navigator, "onLine", "get").mockReturnValue(false); });

  it("says the change was not saved and loads the cards again on request", async () => {
    render(<FailedWriteRecovery />);
    act(() => {
      window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_FAILED_EVENT, { detail: { method: "POST", path: "/api/nodes", body: JSON.stringify({ title: "t", markdown: "kept text" }) } }));
    });
    const notice = await screen.findByRole("alert");
    expect(notice.textContent).toMatch(/Some changes were not saved/);
    // the panel itself lets clicks through (FailedWriteRecovery.css); only what is in a card takes them
    expect(screen.getByRole("button", { name: "Load again" }).closest(".fwr-card")).not.toBeNull();

    cardsFile.available = true; // back online
    fireEvent.click(screen.getByRole("button", { name: "Load again" }));
    expect(await screen.findByText("Minimize recovery panel")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load again" })).toBeNull();
  });
});
