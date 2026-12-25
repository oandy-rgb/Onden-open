import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import { useT } from "../../lib/i18n";
import { Button } from "./Button";
import { capturePointer } from "../../lib/pointerDrag";
import { classNames } from "../../lib/utils";
import { observeSize } from "../../lib/observeSize";
import { KEYBOARD_BAR_ATTR, SHEET_KEYBOARD_SETTLE_MS, useVirtualKeyboard, visibleContentBottom } from "../../hooks/useVirtualKeyboard";
import "./ui.css";

// DockedSheet (the docked half of the sheet owner, beside ui/Sheet): a bottom panel that is NOT modal.
// Its own file and entry so the code loads with the panel that uses it, not with the first screen, which already carries Sheet. The page behind it stays alive (scrolls, takes
// typing); only the panel's own heights change:
//   bar  — one row docked above the bottom navigation (`dock.bar` is that row; the body is kept, hidden)
//   half — about half the screen, the note above stays visible
//   full — all the room, for a long answer
// It sits on whatever is at the bottom: the bottom navigation, or the keyboard together with the editor's
// formatting row. During input, half leaves room for the note; full uses the remaining viewport.
// Back and Esc are the caller's (hooks/useEscapeKey useDismiss):
// the panel only draws and reports height changes. The page keeps its last lines reachable: the panel's
// height is published as --ui-dock-clearance on the root while it shows.


// The docked sheet's handle: the same strip, but a drag changes the sheet's height
// instead of closing it: down is one height lower, up one higher, a tap on the bar opens it. The card follows
// the finger a little and settles back; the new height is the caller's state.

export type SheetDockHeight = "bar" | "half" | "full";
const DOCK_ORDER: readonly SheetDockHeight[] = ["bar", "half", "full"];
/** How far (px) the finger must travel to change the height, and the least that counts as a tap. */
const DOCK_STEP_PX = 40;
const DOCK_TAP_PX = 6;
const DOCK_FOLLOW_PX = 48;

function SheetDockHandle({ height, onHeightChange }: { height: SheetDockHeight; onHeightChange: (height: SheetDockHeight) => void }) {
  const drag = useRef<{ startY: number; card: HTMLElement; dy: number } | null>(null);
  const down = (event: PointerEvent<HTMLDivElement>) => {
    const card = event.currentTarget.parentElement;
    if (!card || event.button !== 0) return;
    capturePointer(event.currentTarget, event.pointerId);
    card.style.transition = "none";
    drag.current = { startY: event.clientY, card, dy: 0 };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    d.dy = event.clientY - d.startY;
    d.card.style.transform = `translateY(${Math.max(-DOCK_FOLLOW_PX, Math.min(DOCK_FOLLOW_PX, d.dy / 2))}px)`;
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    d.card.style.transition = ""; // Restore the dock's motion rules, including reduced motion.
    d.card.style.transform = "";
    if (event.type !== "pointerup") return;
    const at = DOCK_ORDER.indexOf(height);
    const go = (next: SheetDockHeight) => { if (next !== height) onHeightChange(next); };
    if (d.dy > DOCK_STEP_PX) go(DOCK_ORDER[Math.max(0, at - 1)]);
    else if (d.dy < -DOCK_STEP_PX) go(DOCK_ORDER[Math.min(DOCK_ORDER.length - 1, at + 1)]);
    else if (Math.abs(d.dy) < DOCK_TAP_PX && height === "bar") go("half");
  };
  return <div className="ui-sheet-handle" aria-hidden="true" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />;
}

export type SheetDock = {
  height: SheetDockHeight;
  onHeightChange: (height: SheetDockHeight) => void;
  /** The row shown at the bar height. */
  bar: ReactNode;
};

/** The header button between half and full, for a docked panel's SheetHeader (the caller's dictionary has the words). */
export function SheetDockSizeButton({ height, onHeightChange }: { height: SheetDockHeight; onHeightChange: (height: SheetDockHeight) => void }) {
  const t = useT();
  const label = height === "full" ? t("Half screen") : t("Full screen");
  return (
    <Button variant="ghost" aria-label={label} title={label} onClick={() => onHeightChange(height === "full" ? "half" : "full")}>
      {height === "full" ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
    </Button>
  );
}

/** What the panel sits on, and how far that is above the window's bottom edge. `keyboard`: the person types in the panel. */
type Seat = { on: "navigation" | "row" | "keyboard"; lift: number };
const ON_THE_NAVIGATION: Seat = { on: "navigation", lift: 0 };
const WITH_WINDOW = "data-with-window";
/** Longest a keyboard takes to start going down after the focus left. Nothing moved by then: there is none (a hardware keyboard, a split screen). */
const KEYBOARD_LEAVES_MS = 500;

/** `waiting`: the focus has just moved and the view has not changed since. */
function readSeat(card: HTMLElement | null, keyboardOpen: boolean, was: Seat, waiting: boolean): Seat {
  const lift = Math.max(0, Math.round(window.innerHeight - visibleContentBottom()));
  if (document.querySelector(`[${KEYBOARD_BAR_ATTR}]`)) return { on: "row", lift };
  const focused = document.activeElement;
  // Focus that went nowhere while the keyboard is still up: the keyboard is on its way down, and the panel waits to move with it.
  // The wait ends with the first change of the view, or by itself: a split screen counts as an open keyboard for as long as it is split.
  const leaving = waiting && was.on === "keyboard" && (!focused || focused === document.body);
  const typing = keyboardOpen && !!card && (card.contains(focused) || leaving);
  return { on: typing ? "keyboard" : "navigation", lift };
}

export function DockedSheet({ label, className, cardClassName, dock, children }: {
  label: string; className?: string; cardClassName?: string; dock: SheetDock; children: ReactNode;
}) {
  const card = useRef<HTMLElement>(null);
  const eased = useRef(0);
  // The browser resized the layout (the keyboard on Android): the page is at its new place in that frame, and so is the panel. Easing
  // there would start from a panel pushed off its place by the smaller window. Two frames on, a move eases again.
  const keyboard = useVirtualKeyboard(true, SHEET_KEYBOARD_SETTLE_MS, ({ layoutMoved }) => {
    if (!layoutMoved) return;
    cancelAnimationFrame(eased.current);
    card.current?.setAttribute(WITH_WINDOW, "");
    eased.current = requestAnimationFrame(() => { eased.current = requestAnimationFrame(() => card.current?.removeAttribute(WITH_WINDOW)); });
  });
  const [seat, setSeat] = useState<Seat>(ON_THE_NAVIGATION);

  // Everything the panel's place depends on is read at one moment and committed as one state, so the panel makes one move.
  useLayoutEffect(() => {
    let waited: ReturnType<typeof setTimeout> | undefined;
    const measure = (waiting: boolean) => setSeat((was) => {
      const now = readSeat(card.current, keyboard.open, was, waiting);
      return now.lift === was.lift && now.on === was.on ? was : now;
    });
    // The editor's row appears, and goes, a frame after the focus moves.
    const later = () => {
      requestAnimationFrame(() => measure(true));
      clearTimeout(waited);
      waited = setTimeout(() => measure(false), KEYBOARD_LEAVES_MS);
    };
    measure(false);
    document.addEventListener("focusin", later);
    document.addEventListener("focusout", later);
    return () => { clearTimeout(waited); document.removeEventListener("focusin", later); document.removeEventListener("focusout", later); };
  }, [keyboard.open, keyboard.inset, keyboard.size]);

  // Keep the page's last lines reachable above the panel.
  useEffect(() => {
    const el = card.current;
    if (!el) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty("--ui-dock-clearance", `${Math.round(el.getBoundingClientRect().height)}px`);
    publish();
    const stop = observeSize(el, publish);
    return () => { stop(); root.style.removeProperty("--ui-dock-clearance"); };
  }, []);

  return (
    <section ref={card} aria-label={label} data-height={dock.height} data-typing={seat.on === "keyboard" || undefined} data-on-row={seat.on === "row" || undefined}
      data-keyboard={keyboard.open || undefined} className={classNames("ui-sheet-dock", className, cardClassName)} style={{ "--ui-dock-lift": `${seat.lift}px` } as CSSProperties}>
      <SheetDockHandle height={dock.height} onHeightChange={dock.onHeightChange} />
      {dock.height === "bar" && <div className="ui-sheet-dock__bar">{dock.bar}</div>}
      <div className="ui-sheet-dock__body" hidden={dock.height === "bar"}>{children}</div>
    </section>
  );
}
