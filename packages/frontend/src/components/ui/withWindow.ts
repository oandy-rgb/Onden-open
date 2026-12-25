import { useRef, type RefObject } from "react";

// A bottom panel (ui/Sheet, ui/SheetDock) and a window that changes size under it (the keyboard on Android, a turned screen).

/** Set on a panel for the two frames around such a change: ui.css switches its transitions off then. */
const WITH_WINDOW = "data-with-window";

/** For useVirtualKeyboard's `onView`. The browser resized the layout: the page is at its new place in that frame, and so is the
 *  panel. Easing there would start from a panel pushed off its place by the new window. Two frames on, a move eases again. */
export function useWithWindow(panel: RefObject<HTMLElement | null>) {
  const eased = useRef(0);
  return ({ layoutMoved }: { layoutMoved: boolean }) => {
    if (!layoutMoved) return;
    cancelAnimationFrame(eased.current);
    panel.current?.setAttribute(WITH_WINDOW, "");
    eased.current = requestAnimationFrame(() => { eased.current = requestAnimationFrame(() => panel.current?.removeAttribute(WITH_WINDOW)); });
  };
}
