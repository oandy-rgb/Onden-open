// On a phone-width layout the same details are reachable in the account sheet
// opened from the avatar (AppTopbar). The layout is emulated, not a real device.
// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const writes = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("../lib/localDb", () => ({
  getPendingWrites: vi.fn(async () => writes.list),
  getOldestPendingWriteAt: vi.fn(async () => "2026-11-12 08:00:00"),
}));
vi.mock("../lib/auth-client", () => ({
  authClient: { useSession: () => ({ data: { user: { id: "u1", name: "Andy", email: "a@example.com" } } }), signOut: vi.fn() },
}));
vi.mock("../lib/accountStorage", async (original) => ({ ...await original<typeof import("../lib/accountStorage")>(), boundAccountId: () => "u1" }));

import AppTopbar from "../components/AppTopbar";
import { resetAppState } from "../lib/appStore";
import { noWorkspaceData } from "../lib/api";
import { setLocalePref } from "../lib/i18n";
import { refreshPendingCount, STUCK_AFTER_ATTEMPTS } from "../lib/data/syncStatus";
import { setIncomingProblem } from "../lib/data/incomingStatus";
import { clearPhoneLayout, setPhoneLayout } from "./phoneMedia";

const note = { id: "n1", title: "Trip plan", markdown: "", source_type: "manual" as const, node_type: "content" as const, slug: "n1" };
const stuckQueue = () => [{ id: 1, method: "PATCH", path: "/api/nodes/n1", body: "{}", idem_key: "k", attempts: STUCK_AFTER_ATTEMPTS }];

beforeEach(async () => {
  setPhoneLayout(true); setLocalePref("en");
  resetAppState({ data: { ...noWorkspaceData, nodes: [note] }, online: true });
  writes.list = []; setIncomingProblem(null);
  await refreshPendingCount(null);
});
afterEach(async () => { cleanup(); clearPhoneLayout(); setLocalePref("system"); setIncomingProblem(null); writes.list = []; await refreshPendingCount(null); });

describe("sync details at phone width", () => {
  it("the avatar's sheet shows the reason and the note", async () => {
    const onOpenNote = vi.fn();
    render(<AppTopbar mode="notes" setMode={vi.fn()} onOpenModule={vi.fn()} onOpenFeature={vi.fn()} onOpenPalette={vi.fn()}
      onOpenMembers={vi.fn()} onOpenSettings={vi.fn()} onSyncNow={vi.fn()} onOpenNote={onOpenNote} />);
    writes.list = stuckQueue();
    await act(async () => { await refreshPendingCount("server"); });
    fireEvent.click(screen.getByRole("button", { name: /Andy/ }));
    // The account panel loads on the first avatar click (#2689): wait for its sheet.
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText(/server keeps answering with an error/)).toBeTruthy();
    // Opening the note closes the sheet, which would otherwise cover it.
    fireEvent.click(within(sheet).getByRole("button", { name: "Trip plan" }));
    expect(onOpenNote).toHaveBeenCalledWith("n1");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
