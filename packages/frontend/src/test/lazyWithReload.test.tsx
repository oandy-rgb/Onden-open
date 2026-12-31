import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Suspense } from "react";
import { fireEvent, render, renderHook, screen, waitFor, act } from "@testing-library/react";
import { setNewVersionAvailable, useNewVersionAvailable } from "../lib/newVersion";
import AppErrorBoundary from "../components/AppErrorBoundary";
import {
  BUILD_ID, RELOAD_WINDOW_MS, canAutoReload, chunkReloadPage, installChunkReloadHandler,
  isChunkLoadError, lazyWithReload, markWorkspaceShown, resetChunkReloadForTests, setBeforeChunkReload,
} from "../lib/lazyWithReload";

const KEY = "onden.chunkReload";
const chunkError = () => new TypeError("Failed to fetch dynamically imported module: https://x/_astro/Foo.abc123.js");

function mount(Lazy: React.ComponentType) {
  return render(
    <AppErrorBoundary>
      <Suspense fallback={<div>loading…</div>}>
        <Lazy />
      </Suspense>
    </AppErrorBoundary>,
  );
}

let reload: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {
  sessionStorage.clear();
  resetChunkReloadForTests();
  markWorkspaceShown(); // the app is open, unless a test says it is still opening
  setNewVersionAvailable(false);
  reload = vi.fn<() => void>();
  vi.spyOn(chunkReloadPage, "reload").mockImplementation(reload);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // A deploy: the server answers, and the old hashed file is no longer there.
  vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("lazyWithReload", () => {
  it("passes a successful import through", async () => {
    const Lazy = lazyWithReload(async () => ({ default: () => <div>feature ready</div> }));
    mount(Lazy);
    expect(await screen.findByText("feature ready")).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads once on the first chunk failure and keeps the fallback up", async () => {
    const Lazy = lazyWithReload(() => Promise.reject(chunkError()));
    mount(Lazy);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(screen.getByText("loading…")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    const mark = JSON.parse(sessionStorage.getItem(KEY)!);
    expect(mark.build).toBe(BUILD_ID);
  });

  it("asks once more when the file is still there, instead of an error screen", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("export {}", { status: 200, headers: { "content-type": "text/javascript" } })));
    const factory = vi.fn<() => Promise<{ default: () => React.ReactElement }>>()
      .mockRejectedValueOnce(chunkError())
      .mockResolvedValue({ default: () => <div>feature ready</div> });
    mount(lazyWithReload(factory));
    expect(await screen.findByText("feature ready")).toBeTruthy();
    expect(factory).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
  });

  it("links a lost stylesheet again before asking for the screen", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 200, headers: { "content-type": "text/css" } })));
    const factory = vi.fn<() => Promise<{ default: () => React.ReactElement }>>()
      .mockRejectedValueOnce(new Error("Unable to preload CSS for /_astro/Foo.abc123.css"))
      .mockResolvedValue({ default: () => <div>styled</div> });
    // Not attached: happy-dom would fetch it for real; the test answers for the browser.
    const linked = vi.spyOn(document.head, "appendChild").mockImplementation((node) => node);
    mount(lazyWithReload(factory));
    await waitFor(() => expect(linked).toHaveBeenCalled());
    const link = linked.mock.calls[0]![0] as HTMLLinkElement;
    expect(link.href).toMatch(/\/_astro\/Foo\.abc123\.css$/);
    expect(factory).toHaveBeenCalledTimes(1);
    act(() => { link.onload!(new Event("load")); });
    expect(await screen.findByText("styled")).toBeTruthy();
  });

  it("a stylesheet lost for good opens the screen without it, not the error screen", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const factory = vi.fn<() => Promise<{ default: () => React.ReactElement }>>()
      .mockRejectedValueOnce(new Error("Unable to preload CSS for /_astro/Foo.abc123.css"))
      .mockResolvedValue({ default: () => <div>plain</div> });
    const linked = vi.spyOn(document.head, "appendChild").mockImplementation((node) => node);
    mount(lazyWithReload(factory));
    await waitFor(() => expect(linked).toHaveBeenCalled());
    act(() => { (linked.mock.calls[0]![0] as HTMLLinkElement).onerror!(new Event("error")); });
    expect(await screen.findByText("plain")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  /** What the page does when a stylesheet's request fails: Vite's link errors, and the error names one of them. */
  const loseStyles = (...paths: string[]) => {
    const real = Node.prototype.appendChild;
    for (const path of paths) {
      const link = Object.assign(document.createElement("link"), { rel: "stylesheet" });
      // Not an attribute: happy-dom would fetch it for real.
      Object.defineProperty(link, "href", { value: new URL(path, location.href).href });
      real.call(document.body, link);
      link.dispatchEvent(new Event("error"));
      link.remove();
    }
    window.dispatchEvent(Object.assign(new Event("vite:preloadError", { cancelable: true }), { payload: new Error(`Unable to preload CSS for ${paths[0]}`) }));
  };
  const linkedPaths = (linked: { mock: { calls: unknown[][] } }) =>
    linked.mock.calls.map(([link]) => new URL((link as HTMLLinkElement).href).pathname);
  const answer = (linked: { mock: { calls: unknown[][] } }, from: number, kind: "onload" | "onerror") => {
    for (const [link] of linked.mock.calls.slice(from)) (link as HTMLLinkElement)[kind]!(new Event(kind.slice(2)));
  };

  it("a screen whose stylesheets were lost while it was fetched ahead opens with all of them", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const linked = vi.spyOn(document.head, "appendChild").mockImplementation((node) => node);
    const uninstall = installChunkReloadHandler(window);
    try {
      loseStyles("/_astro/day.abc123.css", "/_astro/DayPane.abc123.css");
      expect(linkedPaths(linked)).toEqual(["/_astro/day.abc123.css", "/_astro/DayPane.abc123.css"]);
      await act(async () => { answer(linked, 0, "onerror"); }); // still no connection
      // Later the import succeeds: Vite does not ask for the stylesheets a second time.
      const factory = vi.fn(async () => ({ default: () => <div>styled</div> }));
      mount(lazyWithReload(factory));
      await waitFor(() => expect(linkedPaths(linked).slice(2)).toEqual(["/_astro/day.abc123.css", "/_astro/DayPane.abc123.css"]));
      expect(factory).not.toHaveBeenCalled();
      await act(async () => { answer(linked, 2, "onload"); });
      expect(await screen.findByText("styled")).toBeTruthy();
      // Back for good: the next screen asks for nothing.
      mount(lazyWithReload(async () => ({ default: () => <div>next</div> })));
      expect(await screen.findByText("next")).toBeTruthy();
      expect(linked).toHaveBeenCalledTimes(4);
    } finally { uninstall(); }
  });

  it("asks for a lost stylesheet again when the network comes back, also for a screen already open", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const linked = vi.spyOn(document.head, "appendChild").mockImplementation((node) => node);
    const uninstall = installChunkReloadHandler(window);
    try {
      loseStyles("/_astro/day.abc123.css");
      window.dispatchEvent(new Event("online")); // the first request is still out: not asked twice
      expect(linked).toHaveBeenCalledTimes(1);
      await act(async () => { answer(linked, 0, "onerror"); });
      window.dispatchEvent(new Event("online"));
      expect(linked).toHaveBeenCalledTimes(2);
      await act(async () => { answer(linked, 1, "onload"); });
      window.dispatchEvent(new Event("online"));
      expect(linked).toHaveBeenCalledTimes(2);
    } finally { uninstall(); }
  });

  it("without a connection each lost stylesheet is asked for once more, not again with every further loss", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const linked = vi.spyOn(document.head, "appendChild").mockImplementation((node) => node);
    const uninstall = installChunkReloadHandler(window);
    try {
      for (let i = 0; i < 20; i++) {
        loseStyles(`/_astro/screen${i}.abc123.css`);
        await act(async () => { answer(linked, i, "onerror"); });
      }
      expect(linked).toHaveBeenCalledTimes(20);
    } finally { uninstall(); }
  });

  it("a stylesheet that gets no answer holds a screen for a few seconds, not for good", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    vi.spyOn(document.head, "appendChild").mockImplementation((node) => node);
    const uninstall = installChunkReloadHandler(window);
    vi.useFakeTimers();
    try {
      loseStyles("/_astro/other.abc123.css");
      mount(lazyWithReload(async () => ({ default: () => <div>opened</div> })));
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(screen.queryByText("opened")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
      expect(screen.getByText("opened")).toBeTruthy();
    } finally { vi.useRealTimers(); uninstall(); }
  });

  it("offline, a failed import is not a deploy: no reload, the error screen shows", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    expect(canAutoReload()).toBe(false);
    const Lazy = lazyWithReload(() => Promise.reject(chunkError()));
    mount(Lazy);
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await screen.findByText("No network right now. Reload once you're back online.");
    expect(reload).not.toHaveBeenCalled();
  });

  it("failed while offline, handler runs once online again: the network, not a deploy, so no reload", async () => {
    // The request died with the connection; a few ms later the browser is online and the file is on the server.
    vi.stubGlobal("fetch", vi.fn(async () => new Response("export {}", { status: 200, headers: { "content-type": "text/javascript" } })));
    const uninstall = installChunkReloadHandler();
    try {
      const event = new Event("vite:preloadError", { cancelable: true });
      Object.assign(event, { payload: chunkError() });
      window.dispatchEvent(event);
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(reload).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(KEY)).toBeNull(); // nothing was spent of the once-per-build allowance
    } finally { uninstall(); }
  });

  it("asks the real server with a HEAD that skips every cache (the service worker never answers a HEAD)", async () => {
    const fetchSpy = vi.fn(async () => new Response("", { status: 404 }));
    vi.stubGlobal("fetch", fetchSpy);
    mount(lazyWithReload(() => Promise.reject(chunkError())));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(fetchSpy).toHaveBeenCalledWith("https://x/_astro/Foo.abc123.js", expect.objectContaining({ method: "HEAD", cache: "no-store" }));
  });

  it("a request that gets no answer is the network: no reload, the error screen shows, a later deploy still reloads", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    mount(lazyWithReload(() => Promise.reject(chunkError())));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    resetChunkReloadForTests();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } })));
    mount(lazyWithReload(() => Promise.reject(chunkError())));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("a transient failure while online does not claim the page was updated", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    mount(lazyWithReload(() => Promise.reject(chunkError())));
    await screen.findByRole("alert");
    expect(screen.queryByText("Onden was updated")).toBeNull();
    expect(renderHook(useNewVersionAvailable).result.current).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("concurrent failures share one reload", async () => {
    const A = lazyWithReload(() => Promise.reject(chunkError()));
    const B = lazyWithReload(() => Promise.reject(chunkError()));
    render(<Suspense fallback={null}><A /><B /></Suspense>);
    await waitFor(() => expect(reload).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a second screen file failing after the reload has started keeps the fallback up", async () => {
    const First = lazyWithReload(() => Promise.reject(chunkError()));
    render(<Suspense fallback={<div>loading…</div>}><First /></Suspense>);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    // The reload mark is written now, but the page has not left yet: another screen file fails in between.
    expect(canAutoReload()).toBe(false);
    const Second = lazyWithReload(() => Promise.reject(chunkError()));
    mount(Second);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByText("loading…").length).toBeGreaterThan(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a failure right after an automatic reload shows the error instead of looping", async () => {
    // The page reloaded a moment ago (same tab, this build).
    sessionStorage.setItem(KEY, JSON.stringify({ build: BUILD_ID, at: Date.now() - 1000 }));
    const Lazy = lazyWithReload(() => Promise.reject(chunkError()));
    mount(Lazy);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Onden was updated")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it("the guard is per build: an old build's mark past the window allows one more reload, the same build's never", () => {
    const old = Date.now() - RELOAD_WINDOW_MS - 1;
    sessionStorage.setItem(KEY, JSON.stringify({ build: "some-older-build", at: old }));
    expect(canAutoReload()).toBe(true);
    sessionStorage.setItem(KEY, JSON.stringify({ build: "some-older-build", at: Date.now() }));
    expect(canAutoReload()).toBe(false);
    sessionStorage.setItem(KEY, JSON.stringify({ build: BUILD_ID, at: old }));
    expect(canAutoReload()).toBe(false);
  });

  it("other errors are not reloaded away", async () => {
    const Lazy = lazyWithReload(() => Promise.reject(new Error("kaboom in module init")));
    mount(Lazy);
    expect(await screen.findByText("Something went wrong")).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it("saves the draft first, then reloads", async () => {
    const order: string[] = [];
    setBeforeChunkReload(async () => { order.push("flush"); return { kind: "safe", recovered: [] }; });
    reload.mockImplementation(() => order.push("reload"));
    mount(lazyWithReload(() => Promise.reject(chunkError())));
    await waitFor(() => expect(order).toEqual(["flush", "reload"]));
  });

  it("keeps the update notice and the automatic retry if the network drops while saving the draft", async () => {
    const notice = renderHook(useNewVersionAvailable);
    const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const save = vi.fn(async () => ({ kind: "safe" as const, recovered: [] })).mockImplementationOnce(async () => {
      network.mockReturnValue(false);
      return { kind: "safe", recovered: [] };
    });
    setBeforeChunkReload(save);
    const first = mount(lazyWithReload(() => Promise.reject(chunkError())));
    await screen.findByText("Not available offline yet");
    expect(save).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(notice.result.current).toBe(true);

    first.unmount();
    network.mockReturnValue(true);
    mount(lazyWithReload(() => Promise.reject(chunkError())));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenCalledTimes(2);
    expect(JSON.parse(sessionStorage.getItem(KEY)!).build).toBe(BUILD_ID);
  });

  it("text only in memory blocks the automatic reload", async () => {
    const notice = renderHook(useNewVersionAvailable);
    setBeforeChunkReload(async () => ({ kind: "memory-only", notes: [{ title: "A", text: "x" }] }));
    mount(lazyWithReload(() => Promise.reject(chunkError())));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(notice.result.current).toBe(true);
  });

  it("the error screen still respects unsaved text when the person presses Reload", async () => {
    const flush = vi.fn(async () => ({ kind: "memory-only" as const, notes: [{ title: "A", text: "x" }] }));
    setBeforeChunkReload(flush);
    mount(lazyWithReload(() => Promise.reject(chunkError())));
    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    await screen.findByText(/Couldn't confirm your text is saved/);
    expect(flush).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
  });

  it("a healthy file after a Vite error does not trigger a second probe of the homepage", async () => {
    // A request takes longer than the failure needs to reach the screen that asked.
    const probe = vi.fn(async (_url: unknown) => { await new Promise((resolve) => setTimeout(resolve, 0)); return new Response("", { status: 200 }); });
    vi.stubGlobal("fetch", probe);
    const uninstall = installChunkReloadHandler(window);
    try {
      mount(lazyWithReload(async () => {
        const failure = chunkError();
        window.dispatchEvent(Object.assign(new Event("vite:preloadError", { cancelable: true }), { payload: failure }));
        throw failure;
      }));
      await screen.findByRole("alert");
      // One probe for each of the two times the screen was asked for, always of the named file, never of "/".
      expect(probe.mock.calls.map(([url]) => String(url))).toEqual(Array(2).fill("https://x/_astro/Foo.abc123.js"));
      expect(screen.queryByText("Onden was updated")).toBeNull();
      expect(reload).not.toHaveBeenCalled();
    } finally { uninstall(); }
  });

  it("a server error without a file name is not evidence of a deploy", async () => {
    const notice = renderHook(useNewVersionAvailable);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    mount(lazyWithReload(() => Promise.reject(new TypeError("Importing a module script failed"))));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(reload).not.toHaveBeenCalled();
    expect(notice.result.current).toBe(false);
  });

  it("a draft flush that hangs still reloads after the timeout", async () => {
    vi.useFakeTimers();
    try {
      setBeforeChunkReload(() => new Promise<never>(() => {}));
      mount(lazyWithReload(() => Promise.reject(chunkError())));
      await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("recognises the browsers' chunk-failure messages", () => {
    expect(isChunkLoadError(chunkError())).toBe(true);
    expect(isChunkLoadError(new TypeError("error loading dynamically imported module: https://x/a.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Unable to preload CSS for /_astro/a.css"))).toBe(true);
    expect(isChunkLoadError(new Error("kaboom"))).toBe(false);
    expect(isChunkLoadError("nope")).toBe(false);
  });
});

describe("vite:preloadError", () => {
  it("reloads once and leaves the failure an error", async () => {
    const uninstall = installChunkReloadHandler(window);
    try {
      const event = new Event("vite:preloadError", { cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    } finally { uninstall(); }
  });

  it("leaves the error alone when the guard says no", async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ build: BUILD_ID, at: Date.now() }));
    const uninstall = installChunkReloadHandler(window);
    try {
      const event = new Event("vite:preloadError", { cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      await act(async () => { await Promise.resolve(); });
      expect(reload).not.toHaveBeenCalled();
    } finally { uninstall(); }
  });

  // Vite's own import(): it tells the page, and only a taken-over event makes it answer undefined instead of throwing.
  const viteImport = (): Promise<{ default: React.ComponentType; ready: () => void }> => {
    const failure = chunkError();
    const event = Object.assign(new Event("vite:preloadError", { cancelable: true }), { payload: failure });
    window.dispatchEvent(event);
    return event.defaultPrevented ? Promise.resolve(undefined as never) : Promise.reject(failure);
  };

  it("a screen that reads its module before showing waits for the reload", async () => {
    const uninstall = installChunkReloadHandler(window);
    try {
      mount(lazyWithReload(() => viteImport().then((mod) => { mod.ready(); return mod; })));
      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("alert")).toBeNull();
    } finally { uninstall(); }
  });

  it("when no server answers, that screen says this part could not be loaded, not that something went wrong", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const uninstall = installChunkReloadHandler(window);
    try {
      mount(lazyWithReload(() => viteImport().then((mod) => { mod.ready(); return mod; })));
      expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load this part of Onden");
      expect(reload).not.toHaveBeenCalled();
    } finally { uninstall(); }
  });
});

// The browser keeps a failed import failed for the life of the page, so a page that is still opening would end on the
// error screen with nothing but a button. Nothing can be lost there: it reloads once by itself.
describe("a file that did not load while the page is still opening", () => {
  const stillThere = () => vi.fn(async () => new Response("", { status: 200, headers: { "content-type": "text/javascript" } }));
  beforeEach(() => resetChunkReloadForTests());

  it("reloads once by itself when the server answers, though the file is still there", async () => {
    vi.stubGlobal("fetch", stillThere());
    mount(lazyWithReload(() => Promise.reject(chunkError())));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("only once: the next failure of this build shows the error screen", async () => {
    vi.stubGlobal("fetch", stillThere());
    sessionStorage.setItem(KEY, JSON.stringify({ build: BUILD_ID, at: 0 }));
    mount(lazyWithReload(() => Promise.reject(chunkError())));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it("stays put when no server answers", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    mount(lazyWithReload(() => Promise.reject(chunkError())));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });
});
