// The rule for a window that lies under the status bar while the browser reports no inset (appShell/statusBarBoot.js, issue #3051).
import { afterEach, describe, expect, it, vi } from "vitest";
import { appHeadEntries } from "../appShell/head";
import { assumedStatusBar } from "../appShell/statusBarBoot.js";

type StatusBarFacts = Parameters<typeof assumedStatusBar>[0];
const headScript = appHeadEntries("capacitor").flatMap((e) => (e.tag === "script" ? [e.text] : [])).join("");

// The owner's tablet, landscape, installed web app: screen 1204×752, window 737 tall (all but the gesture strip).
const TABLET: StatusBarFacts = { standalone: true, samsung: false, android: true, fullscreen: false, width: 1204, height: 737, screenWidth: 1204, screenHeight: 752 };

const CASES: [string, Partial<StatusBarFacts>, number][] = [
  ["the tablet as measured (window under the status bar, gesture strip 15)", {}, 24],
  ["no navigation bar at all: window as tall as the screen", { height: 752 }, 24],
  ["23 unused: still no room for a 24px bar", { height: 729 }, 24],
  ["24 unused: exactly a status bar's room", { height: 728 }, 0],
  ["as in November: status bar and gesture strip outside the window", { height: 714 }, 0],
  ["three-button navigation bar, window under the status bar (48 unused): left as it is", { height: 704 }, 0],
  ["portrait, screen values turned with the device", { width: 752, height: 1189, screenWidth: 752, screenHeight: 1204 }, 24],
  ["portrait, window below the status bar", { width: 752, height: 1165, screenWidth: 752, screenHeight: 1204 }, 0],
  ["landscape, screen values kept portrait", { screenWidth: 752, screenHeight: 1204 }, 24],
  ["landscape, screen values kept portrait, window below the status bar", { height: 714, screenWidth: 752, screenHeight: 1204 }, 0],
  ["split screen side by side", { width: 598 }, 0],
  ["split screen side by side, the window as wide as the screen's short side", { width: 752 }, 0],
  ["split screen top and bottom", { height: 360 }, 0],
  ["floating window", { width: 420, height: 600 }, 0],
  ["page zoom 80% (the window measures larger than the screen)", { width: 1505, height: 921 }, 0],
  ["page zoom 125%", { width: 963, height: 590 }, 0],
  ["an element in full screen (presentation, video)", { height: 752, fullscreen: true }, 0],
  ["a browser tab, or display-mode fullscreen", { standalone: false }, 0],
  ["Samsung Internet, whatever it answers about being installed", { samsung: true, standalone: false, android: false }, 24],
  ["Samsung Internet, a tab (the browser's bars are outside the window)", { samsung: true, standalone: false, height: 660 }, 0],
  ["Samsung Internet, installed, window below the status bar", { samsung: true, height: 714 }, 0],
  ["Samsung Internet, an element in full screen", { samsung: true, height: 752, fullscreen: true }, 0],
  ["the window's width rounded one way, the screen's the other", { screenWidth: 1206 }, 24],
  ["a desktop installed app, maximised, taskbar hidden; iPhone home screen", { android: false, height: 752 }, 0],
];

describe("assumedStatusBar", () => {
  it.each(CASES)("%s", (_name, facts, expected) => {
    expect(assumedStatusBar({ ...TABLET, ...facts })).toBe(expected);
  });
});

/** The head script as the pages run it (text, so it may use nothing outside itself), against the tablet's window. */
describe("the head script", () => {
  const listeners: [EventTarget, string, EventListener][] = [];
  afterEach(() => {
    for (const [target, type, fn] of listeners.splice(0)) target.removeEventListener(type, fn);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("style");
    document.body.innerHTML = "";
    delete (window as { onorientationchange?: unknown }).onorientationchange;
    delete (document as { fullscreenElement?: unknown }).fullscreenElement;
  });
  const assumed = () => document.documentElement.style.getPropertyValue("--onden-assumed-safe-top");
  const size = (width: number, height: number) => {
    vi.stubGlobal("innerWidth", width);
    vi.stubGlobal("innerHeight", height);
  };
  const resize = (width: number, height: number) => { size(width, height); window.dispatchEvent(new Event("resize")); };
  function start(height: number, { standalone = true } = {}) {
    for (const target of [window, document] as EventTarget[]) {
      const add = target.addEventListener.bind(target);
      vi.spyOn(target, "addEventListener").mockImplementation((type, fn) => { listeners.push([target, type, fn as EventListener]); add(type, fn); });
    }
    (window as { onorientationchange?: unknown }).onorientationchange = null;
    vi.spyOn(navigator, "vendor", "get").mockReturnValue("Google Inc.");
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: standalone && q === "(display-mode: standalone)" }));
    vi.stubGlobal("screen", { width: 1204, height: 752 });
    size(1204, height);
    new Function(headScript)();
  }
  const focusField = () => { document.body.innerHTML = "<textarea></textarea>"; document.querySelector("textarea")!.focus(); };

  it("answers at once, and follows the window", () => {
    start(737);
    expect(assumed()).toBe("24px");
    resize(1204, 714);
    expect(assumed()).toBe("0px");
  });
  it("knows Samsung Internet by its name, without the installed-app answer", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/31.0 Chrome/148.0.0.0 Safari/537.36");
    start(737, { standalone: false });
    expect(assumed()).toBe("24px");
    resize(1204, 660);
    expect(assumed()).toBe("0px");
  });
  it("keeps its answer while the keyboard shrinks the window under a text field", () => {
    start(737);
    focusField();
    resize(1204, 372);
    expect(assumed()).toBe("24px");
    resize(1204, 737);
    expect(assumed()).toBe("24px");
  });
  it("sees a window that became short with nothing being typed (split screen)", () => {
    start(737);
    resize(1204, 360);
    expect(assumed()).toBe("0px");
  });
  it("is 0 in full screen, and does not remember that height afterwards", () => {
    start(714);
    focusField();
    const inFullscreen = (el: Element | null) => Object.defineProperty(document, "fullscreenElement", { configurable: true, value: el });
    inFullscreen(document.body);
    resize(1204, 752);
    expect(assumed()).toBe("0px");
    inFullscreen(null);
    resize(1204, 714);
    expect(assumed()).toBe("0px");
  });
});
