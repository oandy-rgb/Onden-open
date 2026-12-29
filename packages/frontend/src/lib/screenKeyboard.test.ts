import { describe, expect, it } from "vitest";
import { KEYBOARD_PX } from "./screenKeyboard";
import { NO_SCREEN_KEYBOARD, screenKeyboardCovers, screenKeyboardSeen, stepScreenKeyboard, type ScreenKeyboard, type ScreenKeyboardEvent } from "./screenKeyboardSteps";

// One test per row of the transition table at the top of screenKeyboard.ts.
const W = 1204;
// The file's two provisional times (no device figure behind them): a change there must change these on purpose.
const RISE_WINDOW_MS = 3000;
const FALLING_EXTEND_MS = 1000;
const press = (at: number, o: Partial<Extract<ScreenKeyboardEvent, { type: "press" }>> = {}): ScreenKeyboardEvent => ({ type: "press", at, onScreen: true, visible: 800, tallest: 800, width: W, fieldFocused: false, ...o });
const view = (at: number, visible: number, o: Partial<Extract<ScreenKeyboardEvent, { type: "view" }>> = {}): ScreenKeyboardEvent => ({ type: "view", at, visible, width: W, scale: 1, ...o });
const run = (events: ScreenKeyboardEvent[], from: ScreenKeyboard = NO_SCREEN_KEYBOARD) => events.reduce(stepScreenKeyboard, from);
const waiting = (at = 0) => run([press(at)]);
const up = () => run([press(0), view(100, 450)]);

describe("screenKeyboard: from idle", () => {
  it("a press by a finger or a pen starts waiting, from the height it found", () => {
    expect(run([press(10)])).toEqual({ phase: "watching", baseline: 800, width: W, until: 10 + RISE_WINDOW_MS, extended: false });
    expect(run([press(10, { visible: 600, tallest: 800 })])).toMatchObject({ phase: "watching", baseline: 600 }); // a window already shrunk is the starting level, not a keyboard
  });
  it("a press by a mouse, a view and a focus change nothing", () => {
    expect(run([press(0, { onScreen: false })])).toBe(NO_SCREEN_KEYBOARD);
    expect(run([view(0, 400)])).toBe(NO_SCREEN_KEYBOARD);
    expect(run([{ type: "focus", at: 0 }])).toBe(NO_SCREEN_KEYBOARD);
  });
  it("a press with another text field holding the keyboard already up: the level to compare with is the tallest, so it is recognised at once", () => {
    const s = run([press(0, { fieldFocused: true, visible: 450, tallest: 800 })]);
    expect(s).toMatchObject({ phase: "up", baseline: 800, shrunk: true });
    expect(run([press(0, { fieldFocused: true, visible: 800, tallest: 800 })]).phase).toBe("watching"); // the field's keyboard is not up: wait for the rise
  });
});

describe("screenKeyboard: waiting", () => {
  it("a drop of more than KEYBOARD_PX within the window is the keyboard", () => {
    expect(run([view(100, 800 - KEYBOARD_PX)], waiting()).phase).toBe("watching"); // exactly the threshold is not enough
    expect(run([view(100, 800 - KEYBOARD_PX - 1)], waiting())).toMatchObject({ phase: "up", baseline: 800, shrunk: true });
  });
  it("is relative to the press, not to the tallest seen: a window shrunk before the press, then a press, is not a keyboard", () => {
    const s = run([press(0, { visible: 600, tallest: 800 }), view(100, 600)]);
    expect(s.phase).toBe("watching"); // still 600: nothing rose
    expect(run([view(200, 600 - KEYBOARD_PX - 1)], s).phase).toBe("up"); // a keyboard that does rise from there is
  });
  it("a drop after the window is a window, not a keyboard", () => {
    expect(run([view(RISE_WINDOW_MS + 1, 400)], waiting())).toBe(NO_SCREEN_KEYBOARD);
    expect(run([view(RISE_WINDOW_MS, 400)], waiting()).phase).toBe("up"); // the window includes its end
  });
  it("a second finger press inside the window keeps the baseline and runs the window on", () => {
    const s = run([press(2000, { visible: 700 })], waiting()); // 700 would be a mid-rise reading: it is not the new level
    expect(s).toMatchObject({ phase: "watching", baseline: 800, until: 2000 + RISE_WINDOW_MS });
  });
  it("a second press inside the window starts from the taller of the old level and what it finds: a keyboard that rose and closed again leaves the view taller", () => {
    const shrunkFirst = run([press(0, { visible: 600, tallest: 800 })]); // a window already short when the first press came
    const s = run([press(2000, { visible: 800 })], shrunkFirst); // the view has grown back by the second press
    expect(s).toMatchObject({ phase: "watching", baseline: 800 });
    expect(run([view(2100, 800 - KEYBOARD_PX - 1)], s).phase).toBe("up"); // a keyboard now is measured from 800, not from 600
    expect(run([view(2100, 600 - KEYBOARD_PX - 1)], shrunkFirst).phase).toBe("up"); // (the old level alone would have needed 450)
  });
  it("a second press after the window, or at another width, starts again from what it finds", () => {
    expect(run([press(RISE_WINDOW_MS + 1, { visible: 700 })], waiting())).toMatchObject({ baseline: 700 });
    expect(run([press(100, { visible: 700, width: 800 })], waiting())).toMatchObject({ baseline: 700, width: 800 });
  });
  it("a mouse press ends the wait", () => {
    expect(run([press(100, { onScreen: false })], waiting())).toBe(NO_SCREEN_KEYBOARD);
  });
  it("the focus runs the window from the later of press and focus", () => {
    const s = run([{ type: "focus", at: 400 }], waiting());
    expect(s).toMatchObject({ until: 400 + RISE_WINDOW_MS });
    expect(run([{ type: "focus", at: 400 }], run([press(1000)]))).toMatchObject({ until: 1000 + RISE_WINDOW_MS }); // a focus before the press does not shorten it
  });
  it("a drop that has started but is not over the threshold yet extends the window once, so a small first step can be followed", () => {
    const s = run([view(RISE_WINDOW_MS - 100, 800 - 120)], waiting());
    expect(s).toMatchObject({ phase: "watching", until: RISE_WINDOW_MS - 100 + FALLING_EXTEND_MS });
    expect(run([view(RISE_WINDOW_MS + 500, 800 - 270)], s).phase).toBe("up"); // the second step, after the original window
    // ONCE: a view that gets a little shorter every 0.9 s does not keep the window open for ever (it used to reach 12.8 s and more)
    let w = waiting();
    for (let t = 900, visible = 790; t < 20_000; t += 900, visible -= 10) w = run([view(t, visible)], w);
    expect(w).toBe(NO_SCREEN_KEYBOARD); // the window ended: after RISE_WINDOW_MS (+ one extension at most) it is not a keyboard
    const last = run([view(RISE_WINDOW_MS - 100, 790)], waiting()); // extended once, to 3900
    expect(run([view(RISE_WINDOW_MS + 500, 780)], last)).toMatchObject({ phase: "watching", until: RISE_WINDOW_MS - 100 + FALLING_EXTEND_MS }); // a second shrink does not extend again
    expect(run([view(RISE_WINDOW_MS + FALLING_EXTEND_MS + 1, 770)], last)).toBe(NO_SCREEN_KEYBOARD);
    expect(run([view(RISE_WINDOW_MS - 100, 800)], waiting())).toMatchObject({ until: RISE_WINDOW_MS }); // no drop, no extension
  });
  it("a width change (rotation, split screen) forgets the press", () => {
    expect(run([view(100, 400, { width: 800 })], waiting())).toBe(NO_SCREEN_KEYBOARD);
  });
  it("a pinch zoom is not a keyboard and does not forget the press; the keyboard that rises after the zoom is out still counts", () => {
    let s = run([view(100, 400, { scale: 2 })], waiting());
    expect(s).toEqual(waiting());
    s = run([view(200, 800, { scale: 1 }), view(300, 450)], s);
    expect(s.phase).toBe("up");
  });
});

describe("screenKeyboard: up", () => {
  it("a later press, by a mouse or a finger, does not end it", () => {
    expect(run([press(500, { onScreen: false })], up())).toEqual(up());
    expect(run([press(500, { visible: 450 })], up())).toEqual(up()); // and its baseline stays the first press's
  });
  it("stays up while the height is still down, and shrunk says so; back within KEYBOARD_PX of the press's level it is no longer covering", () => {
    expect(screenKeyboardCovers(up())).toBe(true);
    const back = run([view(900, 800 - KEYBOARD_PX)], up());
    expect(screenKeyboardSeen(back)).toBe(true); // recognised until the editor is left (the hook's close wait leaves it)
    expect(screenKeyboardCovers(back)).toBe(false);
    expect(screenKeyboardCovers(run([view(950, 450)], back))).toBe(true); // an IME panel switch: it comes back
  });
  it("is not ended by time, and a zoom does not matter", () => {
    expect(screenKeyboardCovers(run([view(RISE_WINDOW_MS * 10, 400, { scale: 2 })], up()))).toBe(true);
  });
  it("a width change starts over", () => {
    expect(run([view(900, 450, { width: 800 })], up())).toBe(NO_SCREEN_KEYBOARD);
  });
});

describe("screenKeyboard: leave", () => {
  it("ends waiting and up", () => {
    expect(run([{ type: "leave" }], waiting())).toBe(NO_SCREEN_KEYBOARD);
    expect(run([{ type: "leave" }], up())).toBe(NO_SCREEN_KEYBOARD);
    expect(screenKeyboardSeen(NO_SCREEN_KEYBOARD)).toBe(false);
  });
});
