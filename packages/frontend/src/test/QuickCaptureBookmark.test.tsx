// A capture that is nothing but one web address becomes a bookmark while
// online (POST /api/bookmark: the server fetches title, summary and picture),
// then goes where the capture goes. With other words, offline, or when the
// server does not make the bookmark, it is saved as an ordinary capture and
// the link is kept. A link shared alone (its page title above it) counts too.
import { beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const sendOrQueue = vi.fn();
vi.mock("../lib/data/writeQueue", async (original) => ({
  ...await original<typeof import("../lib/data/writeQueue")>(),
  submitWrite: async (r: { method: string; path: string; body: string | null }) => {
    const value = await sendOrQueue(r.method, r.path, r.body);
    return value === undefined ? { status: "queued" } : { status: "synced", value };
  },
}));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  upsertNode: async () => {},
  removeNode: async () => {},
}));

import QuickCapture from "../modules/capture/QuickCapture";
import { captureDestinationPref } from "../modules/capture/captureDestination";
import { bindAccountStorage } from "../lib/accountStorage";
import { ApiError } from "../lib/api";
import type { ContentNode } from "@onden/contract";
import { getAppState, resetAppState, setData } from "../lib/appStore";
import { captureWriter } from "../lib/data";
import { PREFS, removePref } from "../lib/prefs";
import type { IncomingShare } from "../lib/share/shareInbox";
import { parseSharePayload, type RawShare } from "../lib/share/sharePayload";
import { INBOX_TAG_ID, captureProps, type CaptureProps } from "./helpers/captureProps";

const note = (id: string, title: string): ContentNode =>
  ({ id, title, slug: id, markdown: "", source_type: "manual", node_type: "content" });
const READING = note("n-reading", "Reading list");
const BOOKMARK_ID = "bm-1";

let bookmark: MockInstance<typeof captureWriter.bookmark>;

function renderCapture(over: Partial<CaptureProps> = {}) {
  // The shell's refresh: the server's new bookmark arrives in the store.
  const onRefresh = vi.fn(() => {
    setData((data) => data.nodes.some((n) => n.id === BOOKMARK_ID) ? data : { ...data, nodes: [...data.nodes, note(BOOKMARK_ID, "Example page")] });
  });
  const props = captureProps({ nodes: [READING], startOpen: true, onRefresh, ...over });
  const view = render(<QuickCapture {...props} />);
  return { props, view };
}
const pasteAndSave = async (text: string) => {
  await userEvent.click(await screen.findByRole("textbox"));
  await userEvent.paste(text);
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
};
const posts = () => sendOrQueue.mock.calls.filter(([m, p]) => m === "POST" && p === "/api/nodes")
  .map(([, , body]) => JSON.parse(body as string) as { markdown: string; parent_id: string | null; tag_ids?: string[] });
const calls = (method: string, path: string) => sendOrQueue.mock.calls.filter(([m, p]) => m === method && p === path);

beforeAll(() => { bindAccountStorage("bookmark-user", "https://onden.example/"); });
beforeEach(() => {
  resetAppState();
  setData((data) => ({ ...data, nodes: [READING] }));
  localStorage.clear();
  removePref(PREFS.quickCaptureDraft);
  sendOrQueue.mockReset().mockResolvedValue(undefined);
  captureDestinationPref.store.save(null);
  bookmark?.mockRestore();
  bookmark = vi.spyOn(captureWriter, "bookmark").mockResolvedValue(BOOKMARK_ID);
});

describe("one web address in quick capture", () => {
  it("online, only a link (spaces around it): a bookmark, put in the inbox like a capture", async () => {
    renderCapture();
    await pasteAndSave("  https://example.com/article  \n");
    await waitFor(() => expect(bookmark).toHaveBeenCalledExactlyOnceWith("https://example.com/article"));
    await waitFor(() => expect(calls("PUT", `/api/nodes/${BOOKMARK_ID}/tags/${INBOX_TAG_ID}`)).toHaveLength(1));
    expect(posts()).toHaveLength(0); // no ordinary note as well
    expect(await screen.findByRole("status")).toHaveTextContent("Saved to Inbox");
    expect(screen.getByRole("textbox")).toHaveValue("");
  });

  it("online, under a chosen note: the bookmark is moved under it, not put in the inbox", async () => {
    captureDestinationPref.store.save(READING.id);
    renderCapture();
    await pasteAndSave("https://example.com/article");
    await waitFor(() => expect(calls("PATCH", `/api/nodes/${BOOKMARK_ID}`)).toHaveLength(1));
    expect(JSON.parse(calls("PATCH", `/api/nodes/${BOOKMARK_ID}`)[0]![2] as string)).toMatchObject({ parent_id: READING.id });
    expect(sendOrQueue.mock.calls.some(([, p]) => String(p).includes("/tags/"))).toBe(false);
    expect(getAppState().data.nodes.find((n) => n.id === BOOKMARK_ID)?.parent_id).toBe(READING.id);
  });

  it("a link with a sentence: an ordinary note, link and words kept", async () => {
    renderCapture();
    await pasteAndSave("read this later https://example.com/article");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(bookmark).not.toHaveBeenCalled();
    expect(posts()[0]!.markdown).toBe("read this later https://example.com/article");
  });

  it("a link with words after it: an ordinary note too", async () => {
    renderCapture();
    await pasteAndSave("https://example.com/article\nfor the essay");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(bookmark).not.toHaveBeenCalled();
    expect(posts()[0]!.markdown).toContain("https://example.com/article");
  });

  it("offline: an ordinary note (queued), the link kept", async () => {
    renderCapture({ online: false });
    await pasteAndSave("https://example.com/article");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(bookmark).not.toHaveBeenCalled();
    expect(posts()[0]).toMatchObject({ markdown: "https://example.com/article", tag_ids: [INBOX_TAG_ID] });
  });

  it("the server does not make the bookmark: an ordinary note with the link instead, nothing lost", async () => {
    bookmark.mockRejectedValue(new ApiError(502, "bad gateway"));
    renderCapture();
    await pasteAndSave("https://example.com/article");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(bookmark).toHaveBeenCalledTimes(1);
    expect(posts()[0]).toMatchObject({ markdown: "https://example.com/article", tag_ids: [INBOX_TAG_ID] });
    expect(await screen.findByRole("status")).toHaveTextContent("Saved to Inbox");
  });

  it("the bookmark was made but its place could not be given: it is saved, not made twice", async () => {
    sendOrQueue.mockRejectedValue(new ApiError(403, "forbidden"));
    renderCapture();
    await pasteAndSave("https://example.com/article");
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue(""));
    expect(bookmark).toHaveBeenCalledTimes(1);
    expect(posts()).toHaveLength(0);
    expect(getAppState().toasts.length).toBeGreaterThan(0);
    // Not "Saved to Inbox": it was not put there.
    expect(screen.getByRole("status")).toHaveTextContent(/^Saved$/);
  });
});

describe("a link shared alone (分享 → Onden)", () => {
  let nextShare = 1;
  const incoming = (raw: RawShare, extra: Partial<IncomingShare> = {}): IncomingShare => ({ ...parseSharePayload(raw), id: nextShare++, ...extra });

  it("the page title above the link does not make it an ordinary note: saved as shared, it is a bookmark", async () => {
    renderCapture({ share: incoming({ title: "Example page", url: "https://example.com/article" }) });
    expect(await screen.findByRole("textbox")).toHaveValue("Example page\nhttps://example.com/article");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bookmark).toHaveBeenCalledExactlyOnceWith("https://example.com/article"));
    expect(posts()).toHaveLength(0);
  });

  it("with the fetched title swapped in, still a bookmark", async () => {
    const share = incoming({ url: "https://example.com/article" });
    const { props, view } = renderCapture({ share });
    view.rerender(<QuickCapture {...props} share={{ ...share, titledDraft: "Fetched title\nhttps://example.com/article" }} />);
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue("Fetched title\nhttps://example.com/article"));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(bookmark).toHaveBeenCalledExactlyOnceWith("https://example.com/article"));
  });

  it("words shared with the link, or written in the box, keep it an ordinary note", async () => {
    renderCapture({ share: incoming({ title: "Example page", url: "https://example.com/article" }) });
    await userEvent.click(await screen.findByRole("textbox"));
    await userEvent.paste("\nmy thoughts");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(bookmark).not.toHaveBeenCalled();
    expect(posts()[0]!.markdown).toContain("https://example.com/article");
  });
});
