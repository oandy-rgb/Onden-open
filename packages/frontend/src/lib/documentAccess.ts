// Reading and changing the document for the screens (allowlist: screens do not
// touch document): the root element's theme attributes and styles, the body
// class, finding or creating elements, the text selection, focus.

const root = (): HTMLElement | null => (typeof document === "undefined" ? null : document.documentElement);

// ── root element: theme, density and the CSS variables settings write ──
export function rootAttribute(name: string): string | null {
  return root()?.getAttribute(name) ?? null;
}

/** Set an attribute on `<html>`; `null` removes it. */
export function setRootAttribute(name: string, value: string | null): void {
  if (value === null) root()?.removeAttribute(name);
  else root()?.setAttribute(name, value);
}

/** Set a CSS variable (or property) on `<html>`; `null` removes it. */
export function setRootStyle(name: string, value: string | null): void {
  if (value === null) root()?.style.removeProperty(name);
  else root()?.style.setProperty(name, value);
}

/** A length variable on `<html>` as the browser computed it, in px; 0 when unset or not in px. */
function rootLengthPx(name: string): number {
  const el = root();
  if (!el) return 0;
  return parseFloat(getComputedStyle(el).getPropertyValue(name)) || 0;
}

/** Whether the system draws the window edge to edge, so the page itself lies under the status or navigation bar:
 *  any of the system insets (`styles/chrome-heights.css`) is above 0. */
export function pageUnderSystemBars(): boolean {
  return ["--onden-safe-top", "--onden-safe-right", "--onden-safe-bottom", "--onden-safe-left"].some((name) => rootLengthPx(name) > 0);
}

/** Call `onChange` with the new answer each time `pageUnderSystemBars()` flips; returns the stop. The insets are
 *  read at each window resize: an Android app hands the bars' area to the page only after its first paint, and the
 *  page then grows into it (a resize). */
export function onPageUnderSystemBarsChange(onChange: (under: boolean) => void): () => void {
  if (typeof window === "undefined") return () => {};
  let last = pageUnderSystemBars();
  const check = () => {
    const now = pageUnderSystemBars();
    if (now !== last) { last = now; onChange(now); }
  };
  window.addEventListener("resize", check);
  return () => window.removeEventListener("resize", check);
}

/** Whether the app resolved to its dark theme. */
export function isDarkTheme(): boolean {
  return rootAttribute("data-theme") === "dark";
}

/** Call `onChange` when one of `<html>`'s attributes changes (the theme switch); returns the stop. */
export function observeRootAttributes(attributes: string[], onChange: () => void): () => void {
  const el = root();
  if (!el || typeof MutationObserver === "undefined") return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(el, { attributes: true, attributeFilter: attributes });
  return () => observer.disconnect();
}

/** Call `onChange` when the app's theme switches (the `data-theme` attribute); returns the stop. */
export function observeTheme(onChange: () => void): () => void {
  return observeRootAttributes(["data-theme"], onChange);
}

/** `<meta name=…>` content, created in `<head>` on first use. */
export function setMeta(name: string, content: string): void {
  if (typeof document === "undefined") return;
  let meta = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = name;
    document.head.appendChild(meta);
  }
  meta.content = content;
}

/** Turn a class on `<body>` on or off. */
export function setBodyClass(name: string, on: boolean): void {
  document.body.classList.toggle(name, on);
}

// ── finding, creating, focus ──
/** False in a non-browser run (server render, a worker). */
export function hasDocument(): boolean {
  return typeof document !== "undefined";
}

export function elementById(id: string): HTMLElement | null {
  return document.getElementById(id);
}

export function queryElements<T extends Element = HTMLElement>(selector: string): T[] {
  return typeof document === "undefined" ? [] : [...document.querySelectorAll<T>(selector)];
}
export function queryElement<T extends Element = HTMLElement>(selector: string): T | null {
  return document.querySelector<T>(selector);
}

/** The topmost element at a viewport point (drag targets); null where the DOM cannot say. */
export function elementAtPoint(x: number, y: number): Element | null {
  return document.elementFromPoint?.(x, y) ?? null;
}

/** The note a pane shows (`data-pane-note`, set by the workspace on each side): the one `el` is in, or the one under a
 *  viewport point. A field belongs to the note its pane showed, not only to the element: a pane's editor is reused
 *  when its note changes. */
export function paneNoteOf(el: Element | null): string | null {
  return el?.closest<HTMLElement>("[data-pane-note]")?.dataset.paneNote ?? null;
}
export function paneNoteAt(x: number, y: number): string | null {
  for (const pane of document.querySelectorAll<HTMLElement>("[data-pane-note]")) {
    if (coversPoint(pane, x, y)) return pane.dataset.paneNote ?? null;
  }
  return null;
}

/** Whether `el` is drawn over a viewport point. An element that makes no box of its own (`display: contents`, the
 *  workspace's wrapper while it is not split) measures 0×0: what it holds is what is drawn. */
function coversPoint(el: Element, x: number, y: number): boolean {
  if (getComputedStyle(el).display === "contents") return [...el.children].some((child) => coversPoint(child, x, y));
  const box = el.getBoundingClientRect();
  return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
}

export function activeElement(): Element | null {
  return document.activeElement;
}

/** Asked of an editor that knows where its caret is (the note editor: lib/editorKeyboard). It takes the focus itself and
 *  cancels the event; `detail` is the point the person has since pointed at, or null. */
export const FOCUS_KEEPING_CARET = "onden:focus-keeping-caret";

/**
 * The one way a script gives focus back to a field a person was writing in, with the caret where they were, or at the
 * point they have since pointed at. A plain `focus()` on an editable that is not a form field puts the browser's caret
 * at its very start, and the editor takes that as the person's: the rest of their sentence lands there. An editor that
 * owns its caret places it from its own state, which has followed every change made meanwhile (another person's too).
 */
export function focusKeepingCaret(el: HTMLElement, at: { x: number; y: number } | null): void {
  if (el.dispatchEvent(new CustomEvent(FOCUS_KEEPING_CARET, { detail: at, cancelable: true }))) el.focus({ preventScroll: true });
}

/** Whether `el` is `<body>` (nothing specific has focus or is the target). */
export function isBody(el: EventTarget | Element | null): boolean {
  return el === document.body;
}

/** True while the tab is in the background. */
export function isPageHidden(): boolean {
  return document.hidden;
}

/** Create a detached element (an off-screen file input, a canvas, a host div). */
export function createElement<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K] {
  return document.createElement(tag);
}

/** Append to `<body>` (a transient dialog host, a hidden file input); returns the removal. */
export function appendToBody(el: HTMLElement): () => void {
  document.body.appendChild(el);
  return () => el.remove();
}

/** Insert text at the caret of the focused field as one undoable edit; false when the browser cannot. */
export function insertTextAtCaret(text: string): boolean {
  return Boolean(document.execCommand?.("insertText", false, text));
}

/** The document's base URL, undefined outside a browser. */
export function documentBaseUrl(): string | undefined {
  return typeof document === "undefined" ? undefined : document.baseURI;
}

/** The text position under a viewport point, whichever of the two browser APIs exists. */
export function caretFromPoint(x: number, y: number): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (pos) return { node: pos.offsetNode, offset: pos.offset };
  const range = doc.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

// ── text selection ──
export function selectionText(): string {
  return window.getSelection()?.toString() ?? "";
}

/** The live selection (null where there is none). */
export function currentSelection(): Selection | null {
  return window.getSelection();
}

export function clearSelection(): void {
  window.getSelection()?.removeAllRanges();
}

export function createRange(): Range {
  return document.createRange();
}

/** Call `onChange` whenever the text selection moves; returns the stop. */
export function onSelectionChange(onChange: () => void): () => void {
  document.addEventListener("selectionchange", onChange);
  return () => document.removeEventListener("selectionchange", onChange);
}
