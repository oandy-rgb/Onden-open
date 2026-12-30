// The Android app's status and navigation bars follow the APP's theme. Left alone, Capacitor styles them after the
// system's: a dark app on a light system gets a pale navigation bar below it and dark status icons on a dark page.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setStyle = vi.fn(async (_options: { style: string }) => {});
let native = true;
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => native },
  SystemBars: { setStyle },
  SystemBarsStyle: { Dark: "DARK", Light: "LIGHT", Default: "DEFAULT" },
}));

// Each test starts from a fresh boot: the module that styles the bars keeps what it watches (the inset listener and
// its last answer) for the life of the page, so the modules are loaded anew per test and the window listeners they
// added are taken away afterwards; otherwise the order the tests run in decides the result. Only the file that applies
// the theme is loaded, not the settings registry: that one brings every settings page with it, five times over.
let setRootStyle: typeof import("../lib/documentAccess").setRootStyle;
let applyThemeMode: typeof import("../settings/appearance").applyThemeMode;
const listeners: Array<[string, EventListenerOrEventListenerObject]> = [];
const addListener = window.addEventListener.bind(window);

const styles = () => setStyle.mock.calls.map(([options]) => options.style);

describe("the native system bars follow the app's theme", () => {
  // Drawn edge to edge: the status bar covers the top of the page.
  beforeEach(async () => {
    vi.resetModules();
    vi.spyOn(window, "addEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      listeners.push([type, listener]);
      addListener(type, listener, options);
    });
    ({ setRootStyle } = await import("../lib/documentAccess"));
    ({ applyThemeMode } = await import("../settings/appearance"));
    native = true; setStyle.mockClear(); setRootStyle("--onden-safe-top", "24px");
  });
  afterEach(() => {
    vi.unstubAllGlobals(); native = false; applyThemeMode("light"); setRootStyle("--onden-safe-top", null);
    vi.mocked(window.addEventListener).mockRestore();
    for (const [type, listener] of listeners.splice(0)) window.removeEventListener(type, listener);
  });

  it("at the first theme applied, and at every change while the app is open", async () => {
    applyThemeMode("dark");
    await vi.waitFor(() => expect(styles()).toEqual(["DARK"]));
    applyThemeMode("light");
    await vi.waitFor(() => expect(styles()).toEqual(["DARK", "LIGHT"]));
  });

  it("when the system flips while the app follows it", async () => {
    let flip: (e: { matches: boolean }) => void = () => {};
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: (_: string, l: typeof flip) => { flip = l; }, removeEventListener: () => {} }));
    applyThemeMode("system");
    flip({ matches: true });
    await vi.waitFor(() => expect(styles()).toEqual(["LIGHT", "DARK"]));
  });

  it("is left alone in a browser, where the page cannot set them", async () => {
    native = false;
    applyThemeMode("dark");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(setStyle).not.toHaveBeenCalled();
  });

  it("styles them once the page comes to lie under the bars after the theme was applied (boot, before the first paint)", async () => {
    setRootStyle("--onden-safe-top", null);
    applyThemeMode("dark");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(setStyle).not.toHaveBeenCalled();
    setRootStyle("--onden-safe-top", "24px");
    window.dispatchEvent(new Event("resize"));
    await vi.waitFor(() => expect(styles()).toEqual(["DARK"]));
  });

  it("is left alone when the page is not drawn under the bars, whose colour then follows the system", async () => {
    setRootStyle("--onden-safe-top", null);
    applyThemeMode("dark");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(setStyle).not.toHaveBeenCalled();
  });
});
