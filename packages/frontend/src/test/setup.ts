import "@testing-library/jest-dom";
import fc from "fast-check";
import { seedFastCheck } from "../../../../scripts/lib/testSeed.mjs";
import { afterAll, afterEach, beforeEach, vi } from "vitest";
import { flushNanostoresUnmountTimers, trackNanostoresUnmountTimers } from "./helpers/nanostoresCleanup";
import { EditorView } from "@codemirror/view";
import { assertNoRealNetwork, forbidRealNetwork } from "./helpers/noRealNetwork";
// The registry imports no app module (lib/moduleState.ts), so it is safe to load ahead of a test's vi.mock().
import { clearModuleState } from "../lib/moduleState";
// The app registers its translation tables at boot (bootApp); tests that switch
// locale without booting the app get the same wording.
import "../lib/i18n.app";
// The app fetches the late half after boot; a test that renders a screen directly
// has no such wait, so it gets the whole table at once.
import { registerDictionary } from "../lib/i18n";
import { ZH_TW_LATE } from "../lib/i18n.zh-TW.late";
registerDictionary("zh-TW", ZH_TW_LATE);
// An `fc.assert` that names no seed takes the run's seed, so PROPS_SEED replays it too.
seedFastCheck(fc);
// Likewise the rarer server error codes' wording, which readErrorBody loads before an
// ApiError is built: a test that builds an ApiError directly gets it already loaded.
import { ensureWordingFor } from "../lib/serverErrors";
await ensureWordingFor("a code only the late table words");

// Testing Library's waits start after pending import()s (helpers/asyncWaitsForImports.ts). DOM files only.
if (typeof document !== "undefined") await import("./helpers/asyncWaitsForImports");
if (typeof document !== "undefined") await import("./helpers/keepMutationObservers");

// jsdom has no requestIdleCallback. useAppData defers the full-bootstrap
// hydration to idle (slim-paint memory/latency win); polyfill it here so that
// deferral fires promptly and deterministically under test instead of falling
// back to the 1.2s setTimeout path.
if (typeof (globalThis as Record<string, unknown>).requestIdleCallback !== "function") {
  (globalThis as Record<string, unknown>).requestIdleCallback = (cb: (deadline: { didTimeout: boolean; timeRemaining: () => number }) => void) =>
    setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 }), 0) as unknown as number;
  (globalThis as Record<string, unknown>).cancelIdleCallback = (id: number) => clearTimeout(id);
}

// jsdom has no native modal implementation. Unit tests exercise our lifecycle
// and dismissal guards; browser tests verify actual focus/inert behavior.
// The stub keeps the browser's top layer as far as Esc goes: an Esc keydown
// nobody cancelled is a close request to the top open modal dialog only —
// `cancel` (cancelable), then, unless cancelled, close() and `close`.
// (A `@vitest-environment node` file has no DOM at all.)
if (typeof HTMLDialogElement !== "undefined" && typeof HTMLDialogElement.prototype.showModal !== "function") {
  const topLayer: HTMLDialogElement[] = [];
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
    if (!topLayer.includes(this)) topLayer.push(this);
  };
  HTMLDialogElement.prototype.close = function () {
    const i = topLayer.indexOf(this);
    if (i >= 0) topLayer.splice(i, 1);
    this.open = false;
  };
  const dispatch = EventTarget.prototype.dispatchEvent;
  EventTarget.prototype.dispatchEvent = function (event: Event) {
    const result = dispatch.call(this, event);
    const key = event as KeyboardEvent;
    if (event.type === "keydown" && key.key === "Escape" && !event.defaultPrevented && !key.isComposing) {
      const top = [...topLayer].reverse().find((d) => d.isConnected && d.open);
      if (top && dispatch.call(top, new Event("cancel", { cancelable: true }))) {
        top.close();
        dispatch.call(top, new Event("close"));
      }
    }
    return result;
  };
}

// What a browser does that happy-dom does not (confirmed in Chromium, 2026-11-17): a closed <dialog> is
// display:none, so focus() on a field inside it does nothing (React's autoFocus runs while it is closed); and
// showModal() then runs the dialog focusing steps — focus goes to the [autofocus] control, else the first
// focusable one (the ✕ of a header). Without this a test passes on a dialog whose field has no focus on a device.
if (typeof HTMLDialogElement !== "undefined") {
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, ...args: Parameters<HTMLElement["focus"]>) {
    const dialog = this.closest("dialog");
    if (dialog && dialog !== this && !dialog.open) return;
    focus.apply(this, args);
  };
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    showModal.call(this);
    const first = this.querySelector<HTMLElement>("[autofocus]")
      ?? Array.from(this.querySelectorAll<HTMLElement>("*")).find((el) => el.matches("button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])"));
    first?.focus();
  };
}

// A test never reaches the network (helpers/noRealNetwork.ts): a request nobody stubbed fails the test that made it.
forbidRealNetwork();

// ── Per-test reset ───────────────────────────────────────────────────────────
// Tests run in a shuffled order (vitest.config.ts › sequence.shuffle), so no
// test may lean on what an earlier one left behind. Each file already gets a
// fresh module graph (isolate); this resets what lives across tests inside
// one file: timers, spies and stubbed globals, browser storage, and nodes or
// attributes a test added to <html> or <head>. <body> is left alone: React
// Testing Library unmounts what render() mounted, and a dialog that mounts its
// own root (moduleDialog, confirmDialog) must be closed by the test that
// opened it — pulling its host out from under a live root throws later.
// Only the body's own style and class are reset.
//
// This file imports no app module on purpose: a module imported here would be
// loaded before the test file's vi.mock() calls and escape them. Module-level
// state is emptied after every test through lib/moduleState: each file that keeps
// some registers how it is emptied, and only the modules this test file loaded
// have registered, so a file that never touches a store pays nothing for it.
let headBefore = new Set<Node>();
let htmlAttrsBefore = new Map<string, string>();

beforeEach(() => {
  if (typeof document === "undefined") return;
  headBefore = new Set(document.head.childNodes);
  htmlAttrsBefore = new Map([...document.documentElement.attributes].map((a) => [a.name, a.value]));
});

afterEach(async () => {
  assertNoRealNetwork();
  if (typeof document === "undefined") return;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  const stuck = await clearModuleState("all");
  if (stuck.length > 0) throw new Error(`module state could not be emptied: ${stuck.map((f) => f.name).join(", ")}`, { cause: stuck[0]!.error });
  try { localStorage.clear(); } catch { /* storage may be stubbed away */ }
  try { sessionStorage.clear(); } catch { /* storage may be stubbed away */ }
  const idb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (idb && typeof idb.databases === "function") {
    for (const { name } of await idb.databases()) if (name) idb.deleteDatabase(name);
  }
  for (const node of [...document.head.childNodes]) if (!headBefore.has(node)) node.remove();
  const html = document.documentElement;
  for (const { name } of [...html.attributes]) if (!htmlAttrsBefore.has(name)) html.removeAttribute(name);
  for (const [name, value] of htmlAttrsBefore) if (html.getAttribute(name) !== value) html.setAttribute(name, value);
  document.body.removeAttribute("style");
  document.body.className = "";
});

// Stores whose last listener left run their teardown on a 1s timer (better-auth's
// session store touches `window` there). Run them before jsdom goes away; see
// helpers/nanostoresCleanup.ts.
trackNanostoresUnmountTimers();
afterAll(() => { flushNanostoresUnmountTimers(); });

// A screen starts import()s nobody in the test waits for (BuilderWorkspace loads lib/fontApply after its first paint). A file that
// ends first has its environment torn down under them: "EnvironmentTeardownError: Cannot load …", an unhandled error that fails the
// whole run although every test passed (public run 50899292301). Tests cannot know which imports a screen starts, so every file
// waits here for the ones still loading. A vi.mock factory that never answers would run into the hook's time limit: answer it before the test ends.
afterAll(async () => { await vi.dynamicImportSettled(); });

// happy-dom fires `selectionchange` inside the call that moves the selection; browsers fire it later, as a task of its own.
// CodeMirror 6.43.15 takes the synchronous one, fired while its own update writes the selection to the DOM, for an update inside
// its own update ("Calls to EditorView.update are not allowed while an update is in progress"). So while an editor update runs,
// the event is delivered after it, once however many moves there were (browsers coalesce them); everywhere else it stays
// synchronous (the rest of the app's tests read the selection at once).
let editorUpdating = 0;
const updateEditor = EditorView.prototype.update;
EditorView.prototype.update = function (this: EditorView, ...args: Parameters<EditorView["update"]>) {
  editorUpdating++;
  try { return updateEditor.apply(this, args); } finally { editorUpdating--; }
};
if (typeof document !== "undefined") {
  const deliverNow = document.dispatchEvent.bind(document);
  let selectionChangePending = false;
  document.dispatchEvent = ((event: Event) => {
    if (event.type !== "selectionchange" || editorUpdating === 0) return deliverNow(event);
    if (!selectionChangePending) {
      selectionChangePending = true;
      setTimeout(() => { selectionChangePending = false; deliverNow(event); }, 0);
    }
    return true;
  }) as typeof document.dispatchEvent;
}
