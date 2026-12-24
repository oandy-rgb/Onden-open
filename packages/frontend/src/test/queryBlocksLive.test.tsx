// Both query blocks in a note read the server (POST /api/query) and ask again when something changes; the onden-base
// block draws what this device holds while it cannot ask.

import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import OndenBaseBlock from "../components/OndenBaseBlock";
import OndenQueryBlock from "../components/OndenQueryBlock";
import type { ContentNode } from "../lib/api";

const ticks: Array<() => unknown> = [];
let online = true;
vi.mock("../lib/liveInvalidation", () => ({ useLiveRefetch: (topic: string, refetch: () => unknown) => { if (topic === "changed") ticks.push(refetch); } }));
vi.mock("../lib/appStore", async (original) => ({ ...await original<typeof import("../lib/appStore")>(), useOnline: () => online }));

const answer = (body: unknown, status = 200) => ({
  ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)),
}) as unknown as Response;
const page = (...titles: string[]) => answer({
  rows: titles.map((title) => ({ id: title, slug: title, title, attributes: { stage: "from server" }, updated_at: "2026-01-01T00:00:00Z" })),
  total: titles.length, next: null,
});
const local = [{ id: "l", title: "Held here", slug: "l", markdown: "", node_type: "content", attrs: { stage: "from device" } }] as unknown as ContentNode[];
const BASE = "views:\n  - type: table\n    order: [file.name, stage]";

/** A change somewhere: what every registered "changed" refetch does. */
const change = () => act(async () => { await ticks[ticks.length - 1]!(); });

describe("query blocks", () => {
  afterEach(() => { vi.unstubAllGlobals(); ticks.length = 0; online = true; });

  it("onden-base lists the server's rows and their shown properties, and follows a change", async () => {
    let now = page("First");
    const fetchMock = vi.fn((..._args: unknown[]) => Promise.resolve(now));
    vi.stubGlobal("fetch", fetchMock);
    render(<OndenBaseBlock source={BASE} nodes={local} />);
    expect(await screen.findByText("First")).toBeTruthy();
    expect(screen.getByText("from server")).toBeTruthy();
    expect(screen.queryByText("Held here")).toBeNull();
    expect(JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body))).toEqual({ base: BASE });

    now = page("First", "Second");
    await change();
    expect(await screen.findByText("Second")).toBeTruthy();
  });

  it("onden-base follows `next` so every row the view lists is drawn", async () => {
    const first = answer({ rows: [{ id: "a", slug: "a", title: "Page one", attributes: {} }], total: 2, next: 1 });
    const second = answer({ rows: [{ id: "b", slug: "b", title: "Page two", attributes: {} }], total: 2, next: null });
    const fetchMock = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    vi.stubGlobal("fetch", fetchMock);
    render(<OndenBaseBlock source={BASE} nodes={local} />);
    expect(await screen.findByText("Page two")).toBeTruthy();
    expect(screen.getByText("Page one")).toBeTruthy();
    expect(JSON.parse(String((fetchMock.mock.calls[1]![1] as RequestInit).body))).toMatchObject({ offset: 1 });
  });

  it("onden-base draws this device's notes offline, without asking, and when the server cannot be asked", async () => {
    const fetchMock = vi.fn(() => Promise.reject(new TypeError("network")));
    vi.stubGlobal("fetch", fetchMock);
    online = false;
    const offline = render(<OndenBaseBlock source={BASE} nodes={local} />);
    expect(screen.getByText("Held here")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    offline.unmount();

    online = true;
    render(<OndenBaseBlock source={BASE} nodes={local} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByText("Held here")).toBeTruthy();
  });

  it("onden-query follows a change, and keeps its rows when a later ask cannot reach the server", async () => {
    let now: () => Promise<Response> = () => Promise.resolve(page("First"));
    vi.stubGlobal("fetch", vi.fn(() => now()));
    render(<OndenQueryBlock source="tags: reading" />);
    expect(await screen.findByText("First")).toBeTruthy();

    now = () => Promise.resolve(page("Renamed"));
    await change();
    expect(await screen.findByText("Renamed")).toBeTruthy();

    now = () => Promise.reject(new TypeError("network"));
    await change();
    expect(screen.getByText("Renamed")).toBeTruthy();
  });
});

describe("query blocks in a note that is rebuilt", () => {
  afterEach(() => { vi.unstubAllGlobals(); ticks.length = 0; });

  it("a rebuilt block shows the rows it had, without falling back or starting over", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(page("Served")));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<OndenBaseBlock key="1" source={BASE} nodes={local} />);
    expect(await screen.findByText("Served")).toBeTruthy();
    view.rerender(<OndenBaseBlock key="2" source={BASE} nodes={local} />);
    expect(screen.getByText("Served")).toBeTruthy();
    expect(screen.queryByText("Held here")).toBeNull();
  });

  it("rebuilds and changes during a slow ask still end with an answer on screen, one ask at a time", async () => {
    const waiting: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => waiting.push(resolve)));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<OndenQueryBlock key="0" source="tags: slow" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    for (let i = 1; i <= 5; i++) {
      view.rerender(<OndenQueryBlock key={String(i)} source="tags: slow" />);
      await act(async () => { void ticks[ticks.length - 1]!(); });
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => waiting[0]!(page("Arrived")));
    expect(screen.getByText("Arrived")).toBeTruthy();
    // The changes that came meanwhile: exactly one more ask.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => waiting[1]!(page("Newer")));
    expect(screen.getByText("Newer")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a request that never answers is given up, and the next change asks again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetchMock = vi.fn((): Promise<Response> => new Promise(() => {}));
      vi.stubGlobal("fetch", fetchMock);
      render(<OndenQueryBlock source="tags: hung" />);
      await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      fetchMock.mockImplementation(() => Promise.resolve(page("Back")));
      await change();
      expect(await screen.findByText("Back")).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("a block closed between pages does not read the rest", async () => {
    const waiting: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => waiting.push(resolve)));
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<OndenBaseBlock source={`${BASE}\n    name: closed`} nodes={local} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => waiting[0]!(answer({ rows: [{ id: "a", slug: "a", title: "Page one", attributes: {} }], total: 2, next: 1 })));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
