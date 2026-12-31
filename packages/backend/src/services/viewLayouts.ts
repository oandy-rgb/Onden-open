// What a stored view's `layout` may be (docs/architecture/views-as-modules.md): the whiteboard, the note's own 「內容」,
// a layout a module gives a note's tab row, or a retired one (@onden/markdown isRetiredViewLayout). Module layouts are
// filled by registerModuleEffects from ModuleDefinition.noteViewLayout. A leaf with no module imports, so the services
// can ask it without an import cycle through the module registry. Read at call time, after the registry ran.

import { CONTENT_LAYOUT, isRetiredViewLayout } from "@onden/markdown/contract";

export type ViewLayout = string;

/** The whiteboard shown as a tab on the owner's page. A whiteboard view has no rows (its cards live on the board,
 *  canvas_memberships), the record only keeps that the tab exists, its name and its place among the tabs. */
export const WHITEBOARD_LAYOUT = "canvas";

// The note's own text as a tab (「內容」) is the layout CONTENT_LAYOUT (@onden/markdown): a note with no record of it shows the
// built-in tab first and always (every note made before this layout existed); a note with one lets the person move, rename or
// hide it (`layout_config.hidden`, the same key the whiteboard's record uses). The record holds no data, so search, publishing
// and export do not look at it. Note-only, like the slides' tab (a tag's first tab is its list, which has no record).

/** Layouts a module gives a NOTE's views (the slides' 「簡報」 tab): stored on the
 *  note like the whiteboard — `assertLayoutImported` needs the module on.
 *  Filled by registerModuleEffects from ModuleDefinition.noteViewLayout. */
const noteLayouts = new Set<ViewLayout>();

export function registerNoteViewLayout(id: ViewLayout): void {
  noteLayouts.add(id);
}

/** The layouts modules give a note's tab row, in registry order. */
export function noteViewLayouts(): ViewLayout[] {
  return [...noteLayouts];
}

/** A layout only a note's tab row takes (the slides' 「簡報」): a tag's views refuse it. */
export function isNoteOnlyViewLayout(id: unknown): boolean {
  return id === CONTENT_LAYOUT || (typeof id === "string" && noteLayouts.has(id));
}

/** A retired layout is accepted too: an older app or a backup sends it, and refusing would lose the view (and could
 *  leave the write stuck in a queue). */
export function isStoredViewLayout(id: unknown): boolean {
  return id === WHITEBOARD_LAYOUT || isNoteOnlyViewLayout(id) || isRetiredViewLayout(id);
}
