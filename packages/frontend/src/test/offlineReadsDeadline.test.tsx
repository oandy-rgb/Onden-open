// @vitest-environment jsdom
// A network that never answers (Wi-Fi off with a VPN still up: requests wait for the connection to time out, they do not
// fail): the reads an open screen waits on end at the one read deadline (lib/api readWithDeadline, 15 s) and the screen
// takes its offline path, and a note's tabs (its saved views, the whiteboard tab among them) come from the list kept
// with the local copy without waiting for the network at all.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const network = vi.hoisted(() => ({ asked: [] as string[], hang: null as unknown as (path: string) => Promise<never> }));
vi.mock("../lib/api", async (original) => {
  const actual = await original<typeof import("../lib/api")>();
  // Every request is left waiting: neither answered nor failed.
  const hang = (path: string) => { network.asked.push(path); return new Promise<never>(() => {}); };
  network.hang = hang;
  return { ...actual, api: vi.fn(hang), apiFetch: vi.fn(hang) };
});
const kept = vi.hoisted(() => ({ views: new Map<string, unknown[]>(), attributes: new Map<string, string>() }));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  loadKeptList: vi.fn(async (key: string) => kept.views.get(key) ?? null),
  storeKeptList: vi.fn(async (key: string, list: unknown[]) => { kept.views.set(key, list); }),
  getNodeAttribute: vi.fn(async (id: string, key: string) => kept.attributes.get(`${id}/${key}`) ?? null),
  hasPendingWrite: vi.fn(async () => false),
  getPendingWrites: vi.fn(async () => []),
}));

import { api, apiFetch } from "../lib/api";
import { getPendingWrites } from "../lib/localDb";
import { inWriteOrder } from "../lib/data/writeLifecycle";
import { noteWriteStarted } from "../lib/data/writeQueue";
import { reads } from "../lib/data";
import { refreshMeta } from "../lib/data/syncEngine";
import { resetOwnerViews, useOwnerViews, type SavedView } from "../lib/ownerViews";
import { removePageFromLayers } from "../modules/handwriting/pageLayers";

const NOTE = "00000000-0000-4000-8000-00000000b001";
const view = (id: string, name: string, layout: string): SavedView => ({
  id, tag_id: "", name, layout, filters: [], sorts: [], group_by: null, visible_fields: [], layout_config: {}, pin_order: 0,
});

/** Where a promise stands after the clock moved: "waiting", or how it settled. */
function track(promise: Promise<unknown>) {
  const state: { now: "waiting" | "resolved" | "rejected"; value?: unknown; error?: unknown } = { now: "waiting" };
  promise.then((value) => { state.now = "resolved"; state.value = value; }, (error) => { state.now = "rejected"; state.error = error; });
  return state;
}

beforeEach(() => {
  network.asked = [];
  kept.views.clear();
  kept.attributes.clear();
  resetOwnerViews();
});

describe("reads an open screen waits on, on a network that never answers", () => {
  it.each([
    ["the note's saved views", () => reads.views.list({ kind: "node", id: NOTE })],
    ["a view's rows", () => reads.views.run({ kind: "node", id: NOTE }, "v1")],
    ["the spaces", () => reads.people.spaces()],
    ["the note itself", () => reads.notes.full(NOTE)],
    ["the note's versions", () => reads.notes.rawVersions(NOTE)],
    ["the attributes panel", () => reads.notes.attributePanel(NOTE)],
    ["what the sync delta does not carry", () => refreshMeta()],
  ])("%s fails as a timeout at the read deadline instead of waiting", async (_name, read) => {
    vi.useFakeTimers();
    try {
      const state = track(read());
      await vi.advanceTimersByTimeAsync(14_000);
      expect(state.now).toBe("waiting");
      await vi.advanceTimersByTimeAsync(2_000);
      expect(state.now).toBe("rejected");
      expect((state.error as { name?: string }).name).toBe("TimeoutError");
    } finally { vi.useRealTimers(); }
  });

  it("a note's paragraphs and drawings fall back to their offline answer at the deadline", async () => {
    kept.attributes.set(`${NOTE}/ink_data`, "stroke-on-this-device");
    vi.useFakeTimers();
    try {
      const paragraphs = track(reads.notes.paragraphs(NOTE));
      const drawing = track(reads.notes.attributeValues(NOTE, ["ink_data"] as const));
      await vi.advanceTimersByTimeAsync(16_000);
      expect(paragraphs.now).toBe("resolved");
      expect(paragraphs.value).toBeNull(); // the panel then reads the note's own text
      expect(drawing.now).toBe("resolved");
      expect(drawing.value).toEqual({ ink_data: "stroke-on-this-device" });
    } finally { vi.useRealTimers(); }
  });

  it("attributeValues with fallback: false rejects on timeout and offline failure while default resolves from local copy", async () => {
    kept.attributes.set(`${NOTE}/pdf_text`, JSON.stringify({ "r1:1": "local" }));
    vi.useFakeTimers();
    try {
      const withFallback = track(reads.notes.attributeValues(NOTE, ["pdf_text"] as const));
      const withoutFallback = track(reads.notes.attributeValues(NOTE, ["pdf_text"] as const, { fallback: false }));
      await vi.advanceTimersByTimeAsync(16_000);
      expect(withFallback.now).toBe("resolved");
      expect(withFallback.value).toEqual({ pdf_text: JSON.stringify({ "r1:1": "local" }) });
      expect(withoutFallback.now).toBe("rejected");
      expect((withoutFallback.error as { name?: string }).name).toBe("TimeoutError");
    } finally { vi.useRealTimers(); }

    vi.mocked(apiFetch).mockImplementation(async () => { throw new TypeError("Failed to fetch"); });
    try {
      await expect(reads.notes.attributeValues(NOTE, ["pdf_text"] as const)).resolves.toEqual({ pdf_text: JSON.stringify({ "r1:1": "local" }) });
      await expect(reads.notes.attributeValues(NOTE, ["pdf_text"] as const, { fallback: false })).rejects.toThrow("Failed to fetch");
    } finally {
      vi.mocked(apiFetch).mockImplementation(network.hang);
    }
  });

  it("deleting a note page succeeds offline when the server is unreachable", async () => {
    vi.mocked(apiFetch).mockImplementation(async () => { throw new TypeError("Failed to fetch"); });
    try {
      await expect(removePageFromLayers(NOTE, "r1:1")).resolves.toBeNull();
    } finally {
      vi.mocked(apiFetch).mockImplementation(network.hang);
    }
  });
});

describe("reading a listed handwriting book's page list and strokes together", () => {
  const pair = [{ key: "note_pages", value: "list" }, { key: "note_ink", value: "ink" }];
  const pending = { id: 1, method: "PUT", path: `/api/nodes/${NOTE}/attributes/note_pages`, body: null, idem_key: null, attempts: 0 };

  it("is one read of both values, never the on-device copy", async () => {
    const get = vi.mocked(apiFetch).mockClear().mockResolvedValueOnce(Response.json(pair));
    expect(await reads.notes.listedInk(NOTE)).toEqual({ pages: "list", ink: "ink" });
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith(`/api/nodes/${NOTE}/attributes?keys=note_pages,note_ink`, expect.objectContaining({ signal: expect.anything(), cache: "no-store" }));
  });

  it("says null for a value the note does not have", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(pair.slice(0, 1)));
    expect(await reads.notes.listedInk(NOTE)).toEqual({ pages: "list", ink: null });
  });

  it.each(["offline", "denied", "a write began meanwhile", "queued meanwhile"])("is null when %s", async (scenario) => {
    for (const row of pair) kept.attributes.set(`${NOTE}/${row.key}`, row.value);
    vi.mocked(apiFetch).mockImplementationOnce(async () => {
      if (scenario === "offline") throw new Error("offline");
      if (scenario === "a write began meanwhile") noteWriteStarted();
      if (scenario === "queued meanwhile") vi.mocked(getPendingWrites).mockResolvedValueOnce([pending]);
      return Response.json(pair, { status: scenario === "denied" ? 403 : 200 });
    });
    if (scenario === "queued meanwhile") vi.mocked(getPendingWrites).mockResolvedValueOnce([]);
    expect(await reads.notes.listedInk(NOTE)).toBeNull();
  });

  it("does not ask while a write of the note is queued, unreadable, or still being recorded", async () => {
    const get = vi.mocked(apiFetch).mockClear();
    vi.mocked(getPendingWrites).mockResolvedValueOnce([pending]).mockRejectedValueOnce(new Error("queue unavailable"));
    expect(await reads.notes.listedInk(NOTE)).toBeNull();
    expect(await reads.notes.listedInk(NOTE)).toBeNull();
    const writing = inWriteOrder(`node:${NOTE}`, () => Promise.resolve());
    expect(await reads.notes.listedInk(NOTE)).toBeNull();
    await writing;
    expect(get).not.toHaveBeenCalled();
  });

  it("ends at the read deadline even when the copy on this device holds matching values", async () => {
    for (const row of pair) kept.attributes.set(`${NOTE}/${row.key}`, row.value);
    vi.useFakeTimers();
    try {
      const state = track(reads.notes.listedInk(NOTE));
      await vi.advanceTimersByTimeAsync(14_000);
      expect(state.now).toBe("waiting");
      await vi.advanceTimersByTimeAsync(2_000);
      expect(state.value).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe("a note's tabs on a network that never answers", () => {
  it("shows the tabs kept with the local copy at once, and keeps them when the server read times out", async () => {
    kept.views.set(`views:node:${NOTE}`, [view("canvas-1", "白板", "canvas"), view("cards-1", "卡片", "cards"), view("deck-1", "簡報", "slides")]);
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useOwnerViews({ kind: "node", id: NOTE }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(network.asked).toContain(`/api/nodes/${NOTE}/views`); // the server is still asked
      expect(result.current.status).toBe("ready");
      expect(result.current.views.map((v) => v.name)).toEqual(["白板", "卡片", "簡報"]);
      await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
      expect(result.current.status).toBe("failed");
      expect(result.current.views.map((v) => v.name)).toEqual(["白板", "卡片", "簡報"]);
    } finally { vi.useRealTimers(); }
  });

  it("without a kept list the tabs stop loading at the deadline (failed, so the page stops waiting)", async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useOwnerViews({ kind: "node", id: NOTE }));
      await act(async () => { await vi.advanceTimersByTimeAsync(14_000); });
      expect(result.current.status).toBe("loading");
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      expect(result.current.status).toBe("failed");
      expect(result.current.views).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it("keeps the list the server answers, for the next start", async () => {
    // Mounting starts a read; reload() asked while it runs is one more read after it, and resolves with that answer.
    const first = [view("canvas-1", "白板", "canvas")];
    const second = [view("canvas-1", "白板", "canvas"), view("cards-1", "卡片", "cards")];
    vi.mocked(api)
      .mockImplementationOnce(async () => ({ views: first }) as never)
      .mockImplementationOnce(async () => ({ views: second }) as never);
    const { result } = renderHook(() => useOwnerViews({ kind: "node", id: NOTE }));
    await act(async () => { await result.current.reload(); });
    expect(result.current.views.map((v) => v.name)).toEqual(["白板", "卡片"]);
    await vi.waitFor(() => expect(kept.views.get(`views:node:${NOTE}`)).toEqual(second));
  });
});
