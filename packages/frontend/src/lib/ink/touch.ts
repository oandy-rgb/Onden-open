export { pressedOnScreen } from "../touchHold";

/** This device takes touch input (phone, tablet, touch laptop). The one place
 *  that asks — device checks stay inside lib/ink (guards/ink.guard.test.ts). */
export function deviceHasTouch(): boolean {
  return typeof navigator !== "undefined" && (navigator.maxTouchPoints ?? 0) > 0;
}
