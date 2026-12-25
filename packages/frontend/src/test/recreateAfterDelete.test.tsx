// A note whose id is derived from what it is about (a calendar event, a saved article) is made again under that same id.
// The request key must not be that id: the server keeps a used key 30 days and answers it without running the request,
// so a note deleted and made again would be reported saved while it stayed in the trash.
// These tests run the real writers and write queue against a server that does what app.ts does with a key.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: mocks.api }));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  catchUpWithOtherTabs: vi.fn(), getOldestPendingWriteAt: vi.fn(), addPendingWrite: vi.fn(), getPendingWrites: vi.fn(async () => []), clearPendingWrite: vi.fn(),
  bumpPendingWriteAttempt: vi.fn(), rejectPendingWrite: vi.fn(), storeRejectedWrite: vi.fn(), getRejectedWrites: vi.fn(async () => []), dismissRejectedWrite: vi.fn(),
  upsertNode: vi.fn(async () => {}), removeNode: vi.fn(async () => {}), upsertAttribute: vi.fn(async () => {}),
}));

import { ApiError, noWorkspaceData, type ContentNode } from "../lib/api";
import { getAppState, resetAppState, setData } from "../lib/appStore";
import { bindAccountStorage } from "../lib/accountStorage";
import { bindDomainLifecycle } from "../lib/data/domainWriters";
import { forgetAbandonedAttempts } from "../lib/data/writeQueue";
import { eventNoteId, type ExternalEvent } from "../lib/externalCalendars";
import { setLocalePref } from "../lib/i18n";
import ExternalEventSheet from "../modules/daily/day/external/ExternalEventSheet";

/** Notes by id (`trashed`: in the trash) and the request keys already spent. */
function server() {
  const notes = new Map<string, ContentNode & { trashed?: boolean }>();
  const used = new Set<string>();
  mocks.api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method !== "POST") return {};
    const key = new Headers(init.headers).get("Idempotency-Key")!;
    if (used.has(key)) return { deduped: true };
    const undelete = /^\/api\/nodes\/(.+)\/undelete$/.exec(path);
    if (undelete) {
      notes.get(undelete[1]!)!.trashed = false;
      used.add(key);
      return { ok: true };
    }
    const sent = JSON.parse(String(init.body)) as ContentNode;
    if (notes.has(sent.id)) throw new ApiError(409, JSON.stringify({ error: "note_exists" }));
    const row = { ...sent, slug: sent.id };
    notes.set(sent.id, row);
    used.add(key);
    return row;
  });
  const live = () => [...notes.values()].filter((note) => !note.trashed);
  bindDomainLifecycle({ scheduleUserFolderSync: () => {}, refresh: async () => { setData((state) => ({ ...state, nodes: live() })); } });
  return {
    notes, live,
    /** Delete on the server and in this page's store, as the app's delete does. */
    trash(id: string) { notes.get(id)!.trashed = true; setData((state) => ({ ...state, nodes: state.nodes.filter((n) => n.id !== id) })); },
  };
}

beforeEach(() => {
  bindAccountStorage("recreate-after-delete", "");
  forgetAbandonedAttempts();
  mocks.api.mockReset();
  localStorage.clear();
  setLocalePref("en");
  resetAppState({ data: { ...noWorkspaceData, nodes: [] }, online: true });
});

const event: ExternalEvent = {
  id: "cal-1:event-1", calendar_id: "cal-1", calendar_name: "School", color: "#336699", title: "Seminar", location: "",
  description: "", all_day: true, starts_at: "2026-10-01T00:00:00Z", ends_at: "2026-10-01T00:00:00Z",
  start_day: "2026-10-01", end_day: "2026-10-01",
};

/** Press the sheet's primary button; resolves with the ids it asked to open. */
async function press() {
  const opened = vi.fn();
  const view = render(<ExternalEventSheet event={event} onClose={() => {}} onOpenNode={opened} />);
  await userEvent.click(screen.getByRole("button", { name: /Take notes|Open the note/ }));
  await waitFor(() => expect(opened).toHaveBeenCalled());
  view.unmount();
  return opened.mock.calls.map(([id]) => id as string);
}

describe("a calendar event's note, deleted and taken again", () => {
  it("comes back out of the trash, with what was written in it", async () => {
    const s = server();
    const id = eventNoteId(event);
    await press();
    s.notes.get(id)!.markdown = "what I wrote";
    s.trash(id);

    expect(await press()).toEqual([id]);
    expect(s.live().map((n) => n.id)).toEqual([id]);
    expect(getAppState().data.nodes).toEqual([expect.objectContaining({ id, markdown: "what I wrote" })]);
    expect(getAppState().toasts).toEqual([]);
  });

  it("is made again after the trash was emptied", async () => {
    const s = server();
    const id = eventNoteId(event);
    await press();
    s.trash(id);
    s.notes.delete(id);

    await press();
    expect(s.live().map((n) => n.id)).toEqual([id]);
  });

  it("opens a live note another device made, without an error", async () => {
    const s = server();
    const id = eventNoteId(event);
    s.notes.set(id, { id, title: "Seminar", slug: id, markdown: "from the other device", source_type: "manual", node_type: "content" });

    expect(await press()).toEqual([id]);
    expect(getAppState().data.nodes).toEqual([expect.objectContaining({ id, markdown: "from the other device" })]);
    expect(getAppState().toasts).toEqual([]);
  });
});
