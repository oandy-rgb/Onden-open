import { EditorView, keymap, type Panel } from "@codemirror/view";
import { Prec, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, type DecorationSet } from "@codemirror/view";
import {
  SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery,
  openSearchPanel, search, searchPanelOpen, setSearchQuery,
} from "@codemirror/search";
import { t } from "./i18n";
import { isImeComposing } from "./keys";
import { lastFindQuery, rememberFindText } from "./findInNote";
import { revealFolded } from "./editorFold";

// 「在本篇找字」: Ctrl/Cmd+F inside the note editor (edit or read-only view).
// The match engine, highlighting and next/previous are @codemirror/search's;
// only the panel is ours so it speaks the app's wording and tokens
// (editorFind.css). Matching is literal and case-insensitive, so Chinese and
// English both work with no tokenizer.

/** Counting stops here so a one-letter search in a huge note stays cheap. */
export const FIND_COUNT_CAP = 2000;

export type FindTally = { total: number; current: number; capped: boolean };

/** How many matches `needle` has in the document and which one the selection
 *  is on (1-based; 0 = the selection is not on a match). */
export function tallyMatches(state: EditorState, needle: string): FindTally {
  if (!needle) return { total: 0, current: 0, capped: false };
  const cursor = new SearchQuery({ search: needle }).getCursor(state);
  const { from, to } = state.selection.main;
  let total = 0;
  let current = 0;
  for (let step = cursor.next(); !step.done; step = cursor.next()) {
    total++;
    if (step.value.from === from && step.value.to === to) current = total;
    if (total >= FIND_COUNT_CAP) return { total, current, capped: true };
  }
  return { total, current, capped: false };
}

export function findStatusText(tally: FindTally, hasQuery: boolean): string {
  if (!hasQuery) return "";
  if (tally.total === 0) return t("No results");
  const total = tally.capped ? `${tally.total}+` : String(tally.total);
  return tally.current > 0
    ? t("Match {current} of {total}", { current: tally.current, total })
    : t("{total} matches", { total });
}

// ── Brief highlight after opening a note from search ────────────────────────

const setFlash = StateEffect.define<{ from: number; to: number } | null>();
const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (e.is(setFlash)) {
        // An empty range (a jump to a caret, not to words) has nothing to mark, and a mark over one throws.
        return e.value && e.value.from < e.value.to
          ? Decoration.set([Decoration.mark({ class: "cm-findFlash" }).range(e.value.from, e.value.to)])
          : Decoration.none;
      }
    }
    return tr.docChanged ? deco.map(tr.changes) : deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** The first place the words appear: the whole phrase, else its longest word
 *  (the search box also finds notes by separate words). */
export function firstMatchFor(state: EditorState, words: string): { from: number; to: number } | null {
  const candidates = [words.trim(), ...words.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length)];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const step = new SearchQuery({ search: candidate }).getCursor(state).next();
    if (!step.done) return { from: step.value.from, to: step.value.to };
  }
  return null;
}

const FLASH_MS = 1800;
const flashTimers = new WeakMap<EditorView, number>();

/** Scroll to the first match of `words` and mark it for a moment. Leaves the
 *  caret and focus alone. Returns whether anything matched. */
export function revealFirstMatch(view: EditorView, words: string): boolean {
  const hit = firstMatchFor(view.state, words);
  if (!hit) return false;
  revealRange(view, hit);
  return true;
}

/** How many times a jump aims again, two frames apart. */
const AIM_AGAIN = 6;
const PERSON_ACTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
const aiming = new WeakMap<EditorView, () => void>();

/** An editor that has only just got its text is still measuring its lines: the page's height moves for a few frames,
 *  and a scroll made meanwhile stops short of the place or past it. So aim again while it settles; a fixed number of
 *  times, because the height the editor reports can lag behind the page. Ends at once when the person touches the
 *  page, turns the wheel or presses a key, and when another jump takes over. */
function aimWhileMeasuring(view: EditorView, pos: number): void {
  aiming.get(view)?.();
  let left = AIM_AGAIN;
  const stop = () => {
    left = 0;
    for (const type of PERSON_ACTS) window.removeEventListener(type, stop, true);
  };
  for (const type of PERSON_ACTS) window.addEventListener(type, stop, { capture: true, passive: true });
  aiming.set(view, stop);
  const afterTwoFrames = () => requestAnimationFrame(() => requestAnimationFrame(() => {
    if (left === 0) return;
    if (!view.dom.isConnected) { stop(); return; }
    view.dispatch({ effects: EditorView.scrollIntoView(Math.min(pos, view.state.doc.length), { y: "center" }) });
    if (--left === 0) stop(); else afterTwoFrames();
  }));
  afterTwoFrames();
}

/** Scroll `range` into the middle and mark it for a moment (the same flash as a
 *  search hit). An empty range only scrolls. Leaves the caret and focus alone. */
export function revealRange(view: EditorView, range: { from: number; to: number }): void {
  const hit = { from: Math.min(range.from, range.to), to: Math.max(range.from, range.to) };
  revealFolded(view, hit.from);
  view.dispatch({ effects: [EditorView.scrollIntoView(hit.from, { y: "center" }), setFlash.of(hit)] });
  aimWhileMeasuring(view, hit.from);
  const previous = flashTimers.get(view);
  if (previous) window.clearTimeout(previous);
  flashTimers.set(view, window.setTimeout(() => {
    flashTimers.delete(view);
    if (view.dom.isConnected) view.dispatch({ effects: setFlash.of(null) });
  }, FLASH_MS));
}

/** Whether the current selection was put there by a step to a match (@codemirror/search marks those "select.search"). */
const selectedByFind = StateField.define<boolean>({
  create: () => false,
  update: (byFind, tr) => (tr.selection ? tr.isUserEvent("select.search") : byFind),
});

// ── The panel ───────────────────────────────────────────────────────────────

/** Views whose panel was just opened by the person (Ctrl+F or a button). Only
 *  that first mount selects the box's text; a panel rebuilt while they are
 *  typing must not, or the next key replaces everything typed so far. */
const freshlyOpened = new WeakSet<EditorView>();

function createFindPanel(view: EditorView): Panel {
  const dom = document.createElement("div");
  dom.className = "note-find";
  dom.setAttribute("role", "search");
  dom.setAttribute("aria-label", t("Find in this note"));

  const input = document.createElement("input");
  input.type = "search";
  input.className = "note-find-input";
  // No `main-field` attribute: @codemirror/search selects all of a focused `main-field` box after every step to a
  // match, so the next key typed would replace what was typed so far. openFind and mount() focus the box themselves.
  input.placeholder = t("Find in this note");
  input.setAttribute("aria-label", t("Find in this note"));
  input.autocomplete = "off";
  input.spellcheck = false;
  input.enterKeyHint = "search";

  const status = document.createElement("span");
  status.className = "note-find-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const button = (label: string, glyph: string, onClick: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "note-find-btn tap-target";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.textContent = glyph;
    // Keep the input focused so Enter keeps stepping after a tap.
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", onClick);
    return b;
  };
  const prev = button(t("Previous match"), "↑", () => { findPrevious(view); });
  const next = button(t("Next match"), "↓", () => { findNext(view); });
  const close = button(t("Close find"), "✕", () => closeFind(view));

  const applyQuery = () => {
    rememberFindText(input.value);
    const query = new SearchQuery({ search: input.value });
    view.dispatch({ effects: setSearchQuery.of(query) });
    // Land on the first match at or after the caret as the person types. findNext searches from the selection's end,
    // which after the previous key is the end of its match, so it starts from the selection's start instead: a longer
    // or shorter word stays on the same place. With no match the selection is left as it is.
    if (!input.value || query.getCursor(view.state).next().done) return;
    view.dispatch({ selection: { anchor: view.state.selection.main.from } });
    findNext(view);
  };
  input.addEventListener("input", applyQuery);
  input.addEventListener("keydown", (e) => {
    if (isImeComposing(e)) return;
    if (e.key === "Enter") { e.preventDefault(); (e.shiftKey ? findPrevious : findNext)(view); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(view); }
  });

  dom.append(input, status, prev, next, close);

  const refresh = () => {
    const needle = getSearchQuery(view.state).search;
    if (input.value !== needle && document.activeElement !== input) input.value = needle;
    const tally = tallyMatches(view.state, needle);
    status.textContent = findStatusText(tally, needle.length > 0);
    prev.disabled = next.disabled = tally.total === 0;
  };

  return {
    dom,
    top: true,
    mount() {
      input.value = getSearchQuery(view.state).search;
      if (freshlyOpened.delete(view)) input.select();
      refresh();
    },
    update() { refresh(); },
  };
}

/** Close the panel. A selection the find box made (stepping to a match) becomes a caret after it, so typing resumes
 *  there: left selected it would be replaced by the next key and keeps 「相同的字」 marked (lib/editorSelectionTools).
 *  A selection the person made stays. */
export function closeFind(view: EditorView): void {
  if (view.state.field(selectedByFind, false)) view.dispatch({ selection: { anchor: view.state.selection.main.to } });
  closeSearchPanel(view);
  // The marks belong to the open panel: leave none behind. The words stay
  // remembered (lib/findInNote) so the next Ctrl+F is pre-filled.
  view.dispatch({ effects: [setSearchQuery.of(new SearchQuery({ search: "" })), setFlash.of(null)] });
  view.focus();
}

/** Open the panel pre-filled with `initial` (else the last searched words, else
 *  what is selected). Returns true so it can be a keymap command. */
export function openFind(view: EditorView, initial?: string): boolean {
  const { from, to } = view.state.selection.main;
  const selected = from !== to && to - from <= 200 ? view.state.sliceDoc(from, to) : "";
  const text = (initial ?? selected) || getSearchQuery(view.state).search || lastFindQuery();
  if (text !== getSearchQuery(view.state).search) {
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: text })) });
  }
  if (searchPanelOpen(view.state)) {
    view.dom.querySelector<HTMLInputElement>(".note-find-input")?.select();
    view.dom.querySelector<HTMLInputElement>(".note-find-input")?.focus();
  } else {
    freshlyOpened.add(view);
    openSearchPanel(view);
  }
  return true;
}

export const editorFind: Extension = [
  search({ top: true, createPanel: createFindPanel }),
  flashField,
  selectedByFind,
  Prec.high(keymap.of([{ key: "Mod-f", run: (view) => openFind(view), preventDefault: true }])),
];
