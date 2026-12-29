// What everything that shows or avoids the on-screen keyboard shares. How a keyboard is told apart from any other
// smaller view is lib/screenKeyboardSteps.ts, apart so that only the editor loads it.

/** Marks a bar fixed on top of the on-screen keyboard (the editor's formatting row). */
export const KEYBOARD_BAR_ATTR = "data-keyboard-bar";

/** The visible height must drop by more than this for the drop to be a keyboard (a keyboard covers far more than browser chrome does). */
export const KEYBOARD_PX = 150;
