// 存 a second time, and 存 when the id this device computed is another note's: the request must reach the server as a
// new write, and a taken id must not leave the article unsavable.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { apiMock, sendOrQueueMock, sendWriteMock } = vi.hoisted(() => ({ apiMock: vi.fn(), sendOrQueueMock: vi.fn(), sendWriteMock: vi.fn() }));
vi.mock("../../lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../lib/api")>()), api: apiMock }));
vi.mock("../../lib/data/writeQueue", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../lib/data/writeQueue")>()), sendOrQueue: sendOrQueueMock }));
vi.mock("../../lib/data/onlineWrite", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../lib/data/onlineWrite")>()), sendWrite: sendWriteMock }));

import RssReaderPanel from "./RssReaderPanel";
import { ApiError, noWorkspaceData } from "../../lib/api";
import { getAppState, resetAppState } from "../../lib/appStore";

const source = { id: "s1", title: "Daily", url: "https://example.com/feed.xml", fetch_interval_minutes: 60, last_fetched_at: null,
  last_error: null, auto_tag: null, embed: false, unseen: 1, created_at: "2026-10-01T00:00:00Z" };
const item = { id: "i1", title: "A long story", source_id: "s1", guid: "g1", url: "https://example.com/1",
  published_at: "2026-10-17T00:00:00Z", fetched_at: "2026-10-17T00:00:00Z", seen: false, saved_node_id: null, excerpt: "", image: null };

beforeEach(() => {
  resetAppState({ data: noWorkspaceData, online: true });
  apiMock.mockReset();
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/rss/sources")) return { sources: [source], total_unseen: 1 };
    if (path.startsWith("/api/rss/items/i1")) return { ...item, body: "<p>" + "Full text. ".repeat(200) + "</p>" };
    if (path.startsWith("/api/rss/items")) return { items: [item], next_cursor: null };
    return {};
  });
  sendOrQueueMock.mockReset().mockResolvedValue({});
  sendWriteMock.mockReset().mockResolvedValue({ node_id: "server-id" });
});

async function save() {
  render(<RssReaderPanel online onOpenNode={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: /A long story/ }));
  await userEvent.click((await screen.findAllByRole("button", { name: /Save to notes/ }))[0]!);
}
const saves = () => sendOrQueueMock.mock.calls.filter((c) => String(c[1]).endsWith("/save"));

describe("RSS save", () => {
  it("does not spend the note's id as the idempotency key: saving again after trashing must reach the server", async () => {
    await save();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]![4]).toBeUndefined();
  });

  it("asks once more without the id when the server says it is taken", async () => {
    sendOrQueueMock.mockImplementation(async (_m: string, path: string) => {
      if (path.endsWith("/save")) throw new ApiError(409, JSON.stringify({ error: "node id is taken; mint a new one" }));
      return {};
    });
    await save();
    await waitFor(() => expect(getAppState().toasts.map((t) => t.message)).toContain("Saved — it's a regular note now."));
    expect(sendWriteMock.mock.calls.filter((c) => String(c[1]).endsWith("/save"))).toEqual([["POST", "/api/rss/items/i1/save", {}]]);
  });
});
