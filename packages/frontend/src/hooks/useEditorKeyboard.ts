import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { EditorView } from "@codemirror/view";
import { barClearance, BAR_GAP_PX, barClearancePx, baseRoomPx, keepCaretLineStill, roomSlot, scrollerOf, setBarClearance, SHORT_VISIBLE_PX, TYPING_SHORT_ATTR, whenNotComposing } from "../lib/editorKeyboard";
import { setRootAttribute, setRootStyle } from "../lib/documentAccess";
import { reducedMotion } from "../lib/mediaQuery";
import { afterEndRoomPlaced, collapseEndRoom, endRoom } from "../lib/editorEndRoom";
import { observeSize } from "../lib/observeSize";
import { NO_SCREEN_KEYBOARD, screenKeyboardCovers, screenKeyboardSeen, stepScreenKeyboard, type ScreenKeyboard, type ScreenKeyboardEvent } from "../lib/screenKeyboardSteps";
import { pressedOnScreen } from "../lib/touchHold";
import { forgetOpenKeyboard, keyboardSizeNow, rememberedOpenHeight, useVirtualKeyboard, viewAtPress, visibleViewportBottom } from "./useVirtualKeyboard";

// React side of the editor's keyboard owner; the caret rule and the why are in lib/editorKeyboard.

/** Switching keyboards or IME panels can drop the keyboard for a moment; only one that stays closed this long counts. */
const KEYBOARD_CLOSE_MS = 350;
/** The keyboard's rise is an animation (on a tablet with a tall top row it comes in steps). It is over when what scrolls the
 *  editor has not changed size, and the keyboard's size has not changed, for this many frames; no fixed time. Pans never count. */
const QUIET_FRAMES = 6;
/** A pan that comes this soon after the person's own input answers it (Chrome pans the visual viewport to keep the caret in view). */
const TYPING_PAN_MS = 800;
/** A guess that the keyboard is about to rise (see `short` below) stands this long without the keyboard confirming it. The browser
 *  reports the keyboard some time after the tap, and a tablet's rises in steps; no signal says "it is not coming", so time does.
 *  PROVISIONAL: no figure from a device behind it. */
const GUESS_MS = 700;
/** The longest a guess stands, however the keyboard's size keeps changing (each change restarts the GUESS_MS wait): a size that wobbles
 *  forever must not keep the bars away forever. PROVISIONAL, like GUESS_MS: no figure from a device behind it. */
const GUESS_MAX_MS = 2500;

export interface EditorKeyboardOptions {
  viewRef: RefObject<EditorView | null>;
  barRef: RefObject<HTMLElement | null>;
  /** The bar is shown (touch layout, editor focused). */
  barUp: boolean;
  /** The device has a touch screen but its primary pointer is not a finger (a mouse, trackpad or pen is attached, or the OS says so),
   *  and the editor is focused: there the bar is up once the on-screen keyboard has actually risen after a finger or a pen pressed into
   *  the editor (the result's `barUp`); after a mouse click nothing is watched. */
  watchScreenKeyboard?: boolean;
  /** The person is writing: the editor has focus and is editable. */
  writing: boolean;
  /** A keyboard that was open under a focused editor stayed closed (Android Back, iOS ⌄): leave the editor. */
  onKeyboardClosed: () => void;
}

export function useEditorKeyboard({ viewRef, barRef, barUp: barWanted, watchScreenKeyboard = false, writing, onKeyboardClosed }: EditorKeyboardOptions): { barUp: boolean; barInset: string } {
  // Where only the view shrinking can tell of the on-screen keyboard (a touch screen whose primary pointer is not a finger), what counts as
  // one is decided in one place, lib/screenKeyboard (its transition table is there): this hook feeds it the presses into the editor, the
  // focus, and every reading of the view, and reads whether a keyboard was recognised. A smaller view that is not recognised never raises
  // the bar, never starts the short layout and never makes the editor be left.
  const [screen, setScreen] = useState<ScreenKeyboard>(NO_SCREEN_KEYBOARD);
  const screenRef = useRef(screen);
  const feed = useCallback((e: ScreenKeyboardEvent) => {
    const next = stepScreenKeyboard(screenRef.current, e);
    if (next === screenRef.current) return;
    screenRef.current = next;
    setScreen(next);
  }, []);
  useEffect(() => {
    const dom = viewRef.current?.dom;
    if (!dom) return;
    const press = (e: PointerEvent) => {
      const active = document.activeElement; // before this press moves the focus
      const fieldFocused = !!active?.matches("input,textarea,[contenteditable]:not([contenteditable=false])") && !dom.contains(active);
      feed({ type: "press", at: performance.now(), onScreen: pressedOnScreen(e), fieldFocused, ...viewAtPress() });
    };
    const focus = () => feed({ type: "focus", at: performance.now() });
    dom.addEventListener("pointerdown", press, true);
    dom.addEventListener("focusin", focus);
    return () => { dom.removeEventListener("pointerdown", press, true); dom.removeEventListener("focusin", focus); };
  }, [viewRef, feed]);
  // The editor was left: what was recognised ends with it.
  const watched = useRef(false);
  if (watched.current && !watchScreenKeyboard && screenRef.current.phase !== "idle") feed({ type: "leave" });
  watched.current = watchScreenKeyboard;
  const keyboard = useVirtualKeyboard(barWanted || watchScreenKeyboard, 0, (view) => feed({ type: "view", at: performance.now(), ...view }));
  // A wide touch screen without a finger as primary pointer is neither phone layout nor `(pointer: coarse)`, so nothing else would
  // raise the bar there. Once the keyboard is recognised the bar stays until the editor is left, so a keyboard that blinks while IME
  // panels switch does not take the bar and the short layout away and back.
  const screenKeyboardUp = watchScreenKeyboard && screenKeyboardSeen(screen);
  const barUp = barWanted || screenKeyboardUp;
  const insetRef = useRef(0);
  insetRef.current = keyboard.inset;
  const closedRef = useRef(onKeyboardClosed);
  closedRef.current = onKeyboardClosed;

  // Where the bar is not over the scroller's foot, the page makes room for it instead: the note column ends at the bar (global.css,
  // `html[data-kb-bar]`), so the browser's own caret scrolling stops above it too. Only where the browser resizes the layout for the
  // keyboard (inset 0, bar at bottom 0); iOS places the bar by the inset and keeps the margin below.
  const shortenColumn = barUp && keyboard.inset === 0;
  useEffect(() => {
    const bar = barRef.current;
    if (!shortenColumn || !bar) return;
    const publish = () => setRootStyle("--ac-kb-bar-height", `${Math.round(bar.getBoundingClientRect().height)}px`);
    publish();
    setRootAttribute("data-kb-bar", "");
    const stop = observeSize(bar, publish);
    return () => { stop(); setRootAttribute("data-kb-bar", null); setRootStyle("--ac-kb-bar-height", null); };
  }, [barRef, shortenColumn]);

  // Margin: the caret stays clear of the bar: what of the scroller's foot the bar covers (lib/editorKeyboard barClearancePx).
  // Follows the bar's own height (it changes with a selection) and the scroller's. Where the bar is placed by the inset (only the
  // visual viewport shrank) the bar's top moves with the keyboard, and the margin from the scroller's foot with it: re-measured per
  // inset. That only updates the margin; nothing scrolls because the keyboard moved (the caret rule in lib/editorKeyboard).
  useEffect(() => {
    const view = viewRef.current;
    const bar = barRef.current;
    if (!view) return;
    const apply = () => {
      const px = barUp && bar ? barClearancePx(view, bar.getBoundingClientRect().top, visibleViewportBottom(), insetRef.current) : 0;
      const hidden = barUp ? insetRef.current : 0;
      const now = view.state.field(barClearance, false);
      if (now?.px !== px || now.hidden !== hidden) view.dispatch({ effects: setBarClearance.of({ px, hidden }) });
    };
    apply();
    // The editor's own size too: a note that fits has the page as its scroller until the room under its last line (or typing) makes the
    // note column scroll, and the margin is measured from whichever scrolls then.
    return barUp ? observeSize([bar, scrollerOf(view), view.dom], apply) : undefined;
  }, [viewRef, barRef, barUp, shortenColumn, keyboard.inset]);

  // Room under the last line. On a computer (no touch bar) the comfort room comes when the last line nears the bottom, as always. On a
  // touch screen: where the browser shrinks the layout for the keyboard (Android: the inset stays 0) there is none: the note column
  // ends at the bar and the editor's own bottom padding is the foot, the same from load to the last keystroke. Where only the visual
  // viewport shrinks (iOS: inset > 0) the page cannot be scrolled so far that the end clears keyboard + bar, so ONCE, when the keyboard
  // has settled, the room is put in at the size that covers them (grow-only if the keyboard itself grows); it does not appear or grow
  // while typing. Which one it is comes from the inset the keyboard makes, not from the browser's name.
  const room = useRef(0);
  const touchBar = useRef(barUp);
  touchBar.current = barUp;
  const roomApply = useRef<(px: number) => void>(() => {});
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    let cancel = () => {};
    const apply = (px: number) => {
      if (px === room.current) return;
      room.current = px;
      cancel();
      cancel = whenNotComposing(view, () => {
        if (room.current !== px) return;
        const set = () => view.dispatch({ effects: roomSlot.reconfigure(px > 0 ? endRoom(px, visibleViewportBottom, touchBar.current) : []) });
        // Taking the room away waits for a pressed pointer (it may be on something the room holds down).
        if (px === 0) collapseEndRoom(view, () => { if (room.current === 0) set(); }); else set();
      });
    };
    roomApply.current = apply;
    apply(writing && !touchBar.current ? baseRoomPx(visibleViewportBottom()) : 0);
    return () => { cancel(); roomApply.current = () => {}; };
  }, [viewRef, writing, barUp]); // barUp: a bar that comes up after the focus (the keyboard was seen later) takes the computer's room away again

  // The keyboard has finished opening (once per opening, the size still for KEYBOARD_SETTLE_MS): grow the room if it must,
  // then ask "nearest" once. Keyed on the size, so growth after the first resize restarts the wait (Tab S9, 2026-11-20).
  useEffect(() => {
    if (!writing || !barUp || !keyboard.open) return;
    const view = viewRef.current;
    if (!view) return;
    let quiet = 0;
    let frame = 0;
    let stop = () => {};
    const settled = () => {
      // Once per opening: later changes of the scroller's height (a picture finishing, a hand scroll's rubber band) are not the
      // keyboard and must not pull the page back to the caret. A keyboard that GROWS re-runs this effect (`keyboard.size`).
      stop();
      const cover = Math.round(insetRef.current + (barRef.current?.getBoundingClientRect().height ?? 0) + BAR_GAP_PX);
      const nearest = () => whenNotComposing(view, () => {
        if (view.dom.isConnected && view.hasFocus) view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "nearest" }) });
      });
      if (insetRef.current > 0) {
        roomApply.current(Math.max(room.current, baseRoomPx(visibleViewportBottom()), cover));
        afterEndRoomPlaced(view, nearest); // the room is what lets the end of the note rise above the keyboard: scroll once it is there
      } else nearest();
    };
    const tick = () => { frame = ++quiet >= QUIET_FRAMES ? 0 : requestAnimationFrame(tick); if (!frame) settled(); };
    const restart = () => { quiet = 0; if (!frame) frame = requestAnimationFrame(tick); };
    restart();
    stop = observeSize(scrollerOf(view), restart);
    return () => { cancelAnimationFrame(frame); stop(); };
  }, [viewRef, barRef, writing, barUp, keyboard.open, keyboard.size]);

  // The browser pans the visual viewport after the person typed (Chrome keeps the caret in view), and the bar, placed by the inset,
  // rides with the pan: it can land over the line the caret rule just placed against its old position. Once that pan has been still
  // for QUIET_FRAMES, ONE "nearest" scroll if the caret line is under the bar, and only for a pan that follows the person's own input
  // (`beforeinput`: typing, Enter, paste, IME) within TYPING_PAN_MS. A pan on its own (a hand scroll) never scrolls: the feedback
  // that lib/editorKeyboard describes. The margin is already current here (its effect runs on the same inset change).
  const typedAt = useRef(-Infinity);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !writing) return;
    const arm = () => { typedAt.current = performance.now(); };
    view.contentDOM.addEventListener("beforeinput", arm);
    return () => view.contentDOM.removeEventListener("beforeinput", arm);
  }, [viewRef, writing]);
  useEffect(() => {
    const view = viewRef.current;
    const bar = barRef.current;
    if (!view || !bar || !writing || !barUp || keyboard.inset <= 0 || performance.now() - typedAt.current > TYPING_PAN_MS) return;
    let quiet = 0;
    let frame = 0;
    const tick = () => {
      if (++quiet < QUIET_FRAMES) { frame = requestAnimationFrame(tick); return; }
      frame = 0;
      const caret = view.coordsAtPos(view.state.selection.main.head);
      if (!view.hasFocus || !caret || caret.bottom <= bar.getBoundingClientRect().top) return;
      typedAt.current = -Infinity; // one correction per input
      whenNotComposing(view, () => { if (view.dom.isConnected) view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "nearest" }) }); });
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [viewRef, barRef, writing, barUp, keyboard.inset]);

  // Short typing layout: the shell's top bar and tab strip step aside while the visible height is small (lib/editorKeyboard).
  // Decided once per keyboard size, not per frame; leaving (keyboard closed, focus left, unmount) puts them back.
  // They also start to leave BEFORE the keyboard is measured: no web API gives the keyboard's progress (only its final size, once the
  // browser has resized), so the bars cannot follow it frame by frame; but a keyboard already seen at this width tells how short the
  // screen will be, and on focus the bars begin to leave at the moment the keyboard begins to rise, the two animations overlapping.
  // The guess comes from the same keyboard state (`rememberedOpenHeight`), no second detector. It ends after GUESS_MS: if nothing
  // rose (a hardware keyboard), the bars come back and no more guesses are made until a keyboard is seen up again; if it came, the
  // measured size takes over (a keyboard that rises in steps is still tall at its first step: the guess holds across the steps).
  const [guess, setGuess] = useState<"idle" | "short" | "over">("idle");
  const sizeAtGuess = useRef(0);
  const guessStart = useRef(0);
  const standing = writing && barUp;
  // No guess under "reduce motion" (OS or setting): there is no animation to overlap, and the layout switching a keyboard's time early
  // that is not followed by a keyboard moves the text for nothing.
  if (!standing && guess !== "idle") setGuess("idle");
  else if (standing && guess === "idle" && !keyboard.open && (rememberedOpenHeight() ?? Infinity) < SHORT_VISIBLE_PX && !reducedMotion()) { sizeAtGuess.current = keyboardSizeNow(); guessStart.current = performance.now(); setGuess("short"); }
  // The wait restarts whenever the keyboard's size changes, open or not yet (a keyboard that rises in steps, with a long pause
  // between them, would otherwise get the bars back after the first step and out again after the next; a first step below the open
  // threshold counts too), so it ends GUESS_MS after the last change. Only a wait in which nothing rose at all forgets the keyboard.
  // "Rose" is measured against the size when the guess began (keyboardSizeNow), not against 0: `size` is already above 0 without
  // any keyboard when the browser's own bars came back (what the open threshold filters out), and that must not keep a hardware
  // keyboard's guess alive.
  const risen = keyboard.size;
  const roseRef = useRef(false);
  if (guess !== "short") roseRef.current = false;
  else if (risen > sizeAtGuess.current) roseRef.current = true;
  useEffect(() => {
    if (guess !== "short") return;
    const timer = setTimeout(() => {
      if (!roseRef.current) forgetOpenKeyboard();
      setGuess("over");
    }, Math.max(0, Math.min(GUESS_MS, GUESS_MAX_MS - (performance.now() - guessStart.current))));
    return () => clearTimeout(timer);
  }, [guess, risen]);
  const short = standing && ((keyboard.open && visibleViewportBottom() < SHORT_VISIBLE_PX) || guess === "short");
  useEffect(() => {
    if (!short) return;
    const view = viewRef.current;
    const set = (on: boolean) => setRootAttribute(TYPING_SHORT_ATTR, on ? "" : null);
    if (view) keepCaretLineStill(view, () => set(true)); else set(true);
    return () => { if (view?.dom.isConnected) keepCaretLineStill(view, () => set(false)); else set(false); };
  }, [viewRef, short]);

  // A keyboard that closes under a focused editor, without a blur, strands the bar: report it. "Was open" belongs to the
  // writing session it was seen in: a keyboard that closed while nobody was writing must not make the NEXT tap, with the keyboard
  // still on its way up, count as a close (it left the editor 350 ms after the tap).
  // A shrunk view that was not recognised as a keyboard never ends the writing; a recognised one is measured against the press's height.
  const keyboardCounts = barWanted ? keyboard.open : watchScreenKeyboard && screenKeyboardCovers(screen);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!writing) { wasOpen.current = false; return; }
    if (keyboardCounts) { wasOpen.current = true; return; }
    if (!wasOpen.current) return;
    const timer = setTimeout(() => { wasOpen.current = false; closedRef.current(); }, KEYBOARD_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [keyboardCounts, writing]);

  return { barUp, barInset: `${keyboard.inset}px` };
}
