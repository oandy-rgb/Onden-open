// The loading screen before React (appShell/bootFailureBoot.js): the island loader giving up reloads once by
// lazyWithReload's rule, and after that says so with a button instead of spinning for ever.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { watchBootFailure } from "../appShell/bootFailureBoot.js";
import { canAutoReload } from "../lib/lazyWithReload";
import { SESSION_KEYS } from "../lib/sessionPrefs";

const reload = vi.fn();
const fail = () => window.dispatchEvent(new CustomEvent("astro:hydration-error"));
const screen = () => document.getElementById("app-initial-loading")!;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  reload.mockClear();
  vi.stubGlobal("location", { reload });
  document.body.innerHTML = '<div id="app-initial-loading" data-build="b1"><span>Onden</span></div>';
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

watchBootFailure();

describe("the loading screen when the app's code does not arrive", () => {
  it("reloads once, and leaves a mark lazyWithReload honours", () => {
    fail();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sessionStorage.getItem(SESSION_KEYS.chunkReload)!).build).toBe("b1");
    // lazyWithReload's own build here is "dev": the same build as the mark would refuse, another within 30 s too.
    expect(canAutoReload()).toBe(false);
  });

  it("then says what happened, with a Reload button, instead of reloading again", () => {
    sessionStorage.setItem(SESSION_KEYS.chunkReload, JSON.stringify({ build: "b1", at: 0 }));
    fail();
    expect(reload).not.toHaveBeenCalled();
    expect(screen().querySelector('[role="alert"]')?.textContent).toContain("didn't finish loading");
    screen().querySelector("button")!.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("speaks the chosen language", () => {
    localStorage.setItem("onden.locale", "zh-TW");
    sessionStorage.setItem(SESSION_KEYS.chunkReload, JSON.stringify({ build: "b1", at: 0 }));
    fail();
    expect(screen().querySelector("button")?.textContent).toBe("重新整理");
  });

  it("offline, does not leave the page by itself", () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fail();
    expect(reload).not.toHaveBeenCalled();
    expect(screen().querySelector("button")).not.toBeNull();
  });
});
