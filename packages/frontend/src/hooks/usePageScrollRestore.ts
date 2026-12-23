import { createContext, useContext, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { ownPageScrollRestoration } from "../lib/pageUrl";
import { arriveAtScreen, restorePaneScroll, watchScrolling } from "../lib/pageScrollRestore";
import { hasPendingCursor } from "../lib/cursorHandoff";
import { hasPendingFind } from "../lib/findInNote";
import { pendingReveal } from "../lib/noteReveal";
import { currentEntryId } from "./useUrlLocation";

/** The opening asks for a place of its own in this note (a line to reveal, words to find, a caret handoff). */
const asksForPlace = (noteId: string | null): boolean =>
  noteId !== null && (pendingReveal(noteId) !== null || hasPendingFind(noteId) || hasPendingCursor(noteId));

export type ReadingPlace = {
  /** Same-address details on this page get the first step, before leaving the pane's page. */
  stepDetail?: (direction: "back" | "forward") => boolean;
  scroll?: { view: string; y: number };
  selection?: { anchor: number; head: number };
  /** A second pane's note: whether it is being read or edited. */
  mode?: "edit" | "preview";
  /** The editor's undo history, valid for exactly this text (lib/noteEditorCore). */
  undo?: { doc: string; history: unknown };
};
export const PaneReading = createContext<ReadingPlace | null>(null);
/** Which of the two side-by-side pages this is (`data-pane-id`). What a page writes into a history entry is its own. */
export const PaneSide = createContext<"A" | "B">("A");

export function usePaneReading(ref: RefObject<HTMLElement | null>, id: string | undefined, view: string) {
  const place = useContext(PaneReading);
  // What the element showed when this effect last ran, with or without a place.
  const shown = useRef<{ id: string | undefined; view: string } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const before = shown.current;
    shown.current = { id, view };
    if (!el || !place || !id) return;
    const saved = place.scroll;
    const stop = saved?.view === view && !asksForPlace(id) ? restorePaneScroll(el, saved.y) : undefined;
    // A pane that just got its place (side by side opened, or the window widened into it) still shows
    // the same note: where it is now is where the reader is. Only a new note or view starts at the top.
    const continues = !saved && before?.id === id && before.view === view;
    if (!saved && !continues) el.scrollTop = 0;
    return () => {
      stop?.();
      place.scroll = { view, y: el.scrollTop };
    };
  }, [ref, place, id, view]);
  return place ? undefined : view === "preview" ? "note-preview" : "note-edit";
}

/**
 * Back and Forward return the page to where its history entry was left (see lib/pageScrollRestore). `screen`
 * names what the entry shows (the list, or one note) and `noteId` the note, if one. Call it after `useUrlSync`
 * in the same component: its passive effect writes the entry a new screen belongs to, and this one reads it.
 */
export function usePageScrollRestore(screen: string, noteId: string | null): void {
  const here = useRef<{ entry: string; screen: string } | null>(null);

  // The app owns the page's scroll: the browser's own restoring would move it again after the app did.
  useEffect(() => {
    const releaseRestoration = ownPageScrollRestoration();
    const stopWatching = watchScrolling(() => here.current);
    return () => { releaseRestoration(); stopWatching(); };
  }, []);

  // Layout effect: put the position back before the browser paints, or the screen shows for a frame at the wrong
  // place. Until the entry is known (the effect below), what scrolls is not this screen's: a clamp to the shorter
  // page must not be recorded under the entry just left.
  useLayoutEffect(() => {
    here.current = null;
    return arriveAtScreen({ entry: currentEntryId(), screen, noteId, explicitTarget: asksForPlace(noteId) });
  }, [screen, noteId]);

  useEffect(() => {
    const entry = currentEntryId();
    here.current = entry === null ? null : { entry, screen };
  }, [screen]);
}
