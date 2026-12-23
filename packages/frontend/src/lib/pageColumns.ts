import { useContext, useLayoutEffect, useSyncExternalStore } from "react";
import { PaneCommandsActive } from "./paneCommands";
import { registerModuleState } from "./moduleState";

// The side columns of a full page that has its own. The page says what is open and how to fold it; the shell's two
// top-bar buttons and their shortcuts then work on these instead of the notes list and the info panel
// (hooks/useWorkspacePanes). The shell knows nothing about the page.
//
//   usePageColumns(wide ? { left: { label: t("Calendar and filters"), open, toggle } } : null);
//
// Side by side, only the pane in use (PaneCommandsActive) is heard, so the buttons follow it. A page that publishes
// nothing (a phone, a pane too narrow for columns) leaves the buttons to the shell. The page remembers open or
// closed itself, apart from the shell's own preference.

export type PageColumn = {
  /** What the button and its tooltip call the column (translated by the page). */
  label: string;
  open: boolean;
  toggle: () => void;
};
type PageColumns = { left?: PageColumn; right?: PageColumn };

let current: PageColumns | null = null;
const listeners = new Set<() => void>();
function set(next: PageColumns | null) {
  current = next;
  for (const listener of listeners) listener();
}
// What a mounted page published; a test starts with none.
registerModuleState({ name: "pageColumns.current", scope: "page", clear: () => set(null) });

/** The columns of the page in use, or null when it has none of its own. */
export function useShownPageColumns(): PageColumns | null {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => current,
    () => null,
  );
}

/** Hand the page's columns to the shell while it is mounted and its pane is the one in use. `toggle` must stay
 *  valid between renders (a state setter): it is taken again only when a label or an open state changes. */
export function usePageColumns(columns: PageColumns | null): void {
  const mine = useContext(PaneCommandsActive) ? columns : null;
  const { left, right } = mine ?? {};
  useLayoutEffect(() => {
    if (!mine) return;
    set(mine);
    return () => { if (current === mine) set(null); };
  }, [left?.label, left?.open, right?.label, right?.open]); // eslint-disable-line react-hooks/exhaustive-deps -- the values the shell draws
}
