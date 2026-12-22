// The hook owns the permission; lib/dueSoonRunner, fetched once notifications are allowed, does the checking.
import { renderHook, act, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const taskAgenda = vi.fn(async () => ({ date: "2026-12-22", overdue: [], today: [], upcoming: [] }));
vi.mock("../lib/data", () => ({ reads: { workspace: { taskAgenda: () => taskAgenda() }, push: { key: async () => { throw new Error("no push"); } } }, pushWriter: {} }));

afterEach(() => { vi.unstubAllGlobals(); taskAgenda.mockClear(); });

async function hookWith(permission: NotificationPermission) {
  vi.stubGlobal("Notification", Object.assign(vi.fn(), { permission, requestPermission: vi.fn(async () => "granted" as const) }));
  const { useDueSoonNotifications } = await import("../hooks/useDueSoonNotifications");
  return renderHook(() => useDueSoonNotifications(true));
}

describe("due-soon reminders", () => {
  it("reads nothing until notifications are allowed, then checks at once and on refresh", async () => {
    const { result, unmount } = await hookWith("default");
    await act(async () => { await result.current.refresh(); });
    expect(taskAgenda).not.toHaveBeenCalled();
    Object.assign(Notification, { permission: "granted" });
    await act(async () => { await result.current.requestPermission(); });
    await waitFor(() => expect(taskAgenda).toHaveBeenCalledTimes(1));
    await act(async () => { await result.current.refresh(); });
    expect(taskAgenda).toHaveBeenCalledTimes(2);
    unmount();
  });
});
