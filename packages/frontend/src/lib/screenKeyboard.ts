// "The on-screen keyboard rose", for a touch screen whose primary pointer is not a finger (a mouse, trackpad or pen is attached, or the OS
// says so; #3051). There `(pointer: coarse)` is false and the layout is not a phone's, so nothing but the view getting smaller can say a
// keyboard came, and a smaller view is also a window dragged shorter, a docked devtools panel, a split screen or a pinch zoom. This file is
// the one place that decides; the hook (hooks/useEditorKeyboard) only feeds it events and reads `phase`.
//
// Rule: the keyboard is whatever made the visible height drop by more than KEYBOARD_PX from what it was when a FINGER OR A PEN pressed into the
// editor, within a short window after that press (or after the editor took focus, if later), at the same width, not pinch-zoomed. Nothing
// else is a keyboard, and what is not a keyboard never raises the bar, never starts the short layout and never makes the editor be left.
// Once it is a keyboard it stays one (a later mouse click does not end it) until the height is back within KEYBOARD_PX of the press's, or the
// editor is left.
//
//   phase     event                          to        why
//   idle      press by finger/pen            watching  remember the height now (or the tallest, if another field already has the keyboard up)
//   idle      press by mouse, view, focus    idle      nothing is watched
//   watching  press by finger/pen            watching  the level to compare with is the taller of the old baseline and what is seen now (a keyboard
//                                                      that rose late and closed again leaves the view taller: the next press must start from there);
//                                                      the window runs on from now, and may be extended once more
//   watching  press by mouse                 idle      a click is not a tap that raises a keyboard
//   watching  focus                          watching  the window runs from the later of press and focus
//   watching  view: dropped > KEYBOARD_PX    up        the keyboard (and the zoom check passed: scale <= 1)
//   watching  view: dropped less, falling    watching  the window is extended, ONCE per press, so a first step of 150 px or less can be followed
//                                                      (a view that keeps getting a little shorter cannot keep it open for ever)
//   watching  view: after the window         idle      a window, a panel, a split screen: not a keyboard
//   watching  view: width changed            idle      rotation or split screen
//   watching  view: pinch-zoomed             watching  not a keyboard, and not a reason to forget the press
//   up        press (any)                    up        a click or tap later does not end it
//   up        view: dropped > KEYBOARD_PX    up (shrunk)    still there
//   up        view: back within KEYBOARD_PX  up (not shrunk)  the keyboard went away: the hook's close wait leaves the editor
//   up        view: width changed            idle      rotation: start over
//   any       leave                          idle      the editor was left
//
// Cost, on purpose: a keyboard that rises later than the window (or is raised by the IME's own button) is not seen until the next press
// that it rises after; one that was up before the editor was pressed is only seen when a text field had the focus (it is that field's keyboard).

/** Marks a bar fixed on top of the on-screen keyboard (the editor's formatting row). */
export const KEYBOARD_BAR_ATTR = "data-keyboard-bar";

/** The visible height must drop by more than this for the drop to be a keyboard (a keyboard covers far more than browser chrome does). */
export const KEYBOARD_PX = 150;
/** How long after a press (or the focus it brings) a drop can still be that press's keyboard. PROVISIONAL: no figure from a device;
 *  the repo's records only say the Tab S9's Samsung keyboard rises in steps and slowly (tests use 300 ms steps, ~0.7 s in all). */
const RISE_WINDOW_MS = 3000;
/** A drop has started inside the window but is not yet over KEYBOARD_PX (a first step of 150 px or less): wait this much longer. PROVISIONAL. */
const FALLING_EXTEND_MS = 1000;

export type ScreenKeyboard =
  | { phase: "idle" }
  | { phase: "watching"; baseline: number; width: number; until: number; extended: boolean }
  | { phase: "up"; baseline: number; width: number; shrunk: boolean };

export type ScreenKeyboardEvent =
  | { type: "press"; at: number; onScreen: boolean; visible: number; tallest: number; width: number; fieldFocused: boolean }
  | { type: "focus"; at: number }
  | { type: "view"; at: number; visible: number; width: number; scale: number }
  | { type: "leave" };

export const NO_SCREEN_KEYBOARD: ScreenKeyboard = { phase: "idle" };

export function stepScreenKeyboard(s: ScreenKeyboard, e: ScreenKeyboardEvent): ScreenKeyboard {
  switch (e.type) {
    case "leave":
      return s.phase === "idle" ? s : NO_SCREEN_KEYBOARD;
    case "press": {
      if (s.phase === "up") return s;
      if (!e.onScreen) return s.phase === "idle" ? s : NO_SCREEN_KEYBOARD;
      if (s.phase === "watching" && e.at <= s.until && e.width === s.width) return { phase: "watching", baseline: Math.max(s.baseline, e.visible), width: s.width, until: e.at + RISE_WINDOW_MS, extended: false };
      // A text field that already has the focus has the keyboard up for itself: the press moves the focus, the keyboard stays, so the
      // drop happened before this press. The tallest height seen is then the level to compare with.
      const baseline = e.fieldFocused ? Math.max(e.visible, e.tallest) : e.visible;
      if (baseline - e.visible > KEYBOARD_PX) return { phase: "up", baseline, width: e.width, shrunk: true };
      return { phase: "watching", baseline, width: e.width, until: e.at + RISE_WINDOW_MS, extended: false };
    }
    case "focus":
      return s.phase === "watching" && e.at + RISE_WINDOW_MS > s.until ? { ...s, until: e.at + RISE_WINDOW_MS } : s;
    case "view": {
      if (s.phase === "idle") return s;
      if (e.width !== s.width) return NO_SCREEN_KEYBOARD;
      if (s.phase === "up") {
        const shrunk = s.baseline - e.visible > KEYBOARD_PX;
        return shrunk === s.shrunk ? s : { ...s, shrunk };
      }
      if (e.at > s.until) return NO_SCREEN_KEYBOARD;
      if (e.scale > 1.01) return s; // pinch-zoomed
      if (s.baseline - e.visible > KEYBOARD_PX) return { phase: "up", baseline: s.baseline, width: s.width, shrunk: true };
      if (!s.extended && e.visible < s.baseline && e.at + FALLING_EXTEND_MS > s.until) return { ...s, until: e.at + FALLING_EXTEND_MS, extended: true };
      return s;
    }
  }
}

/** The keyboard has been recognised (and the editor not left since). */
export const screenKeyboardSeen = (s: ScreenKeyboard): boolean => s.phase === "up";
/** Recognised and still covering the screen: what "the keyboard closed" is measured against (the press's height, not the tallest seen). */
export const screenKeyboardCovers = (s: ScreenKeyboard): boolean => s.phase === "up" && s.shrunk;
