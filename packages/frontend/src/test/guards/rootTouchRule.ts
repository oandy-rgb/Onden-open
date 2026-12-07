// The root touch-action rules, one definition for the two guards that read them (tapDelay.guard.test.ts holds the
// rule in styles/global.css, tapDelayEntries.guard.test.ts checks every page served to a finger loads it).
//   - the app: `pan-x pan-y`. A finger pans; no double-tap wait (taps were 205–227 ms late on the owner's tablet
//     with it, 2026-11-17) and no whole-window pinch zoom (owner 2026-12-07).
//   - the published site (`html.onden-site`): `manipulation`. No double-tap wait either, but readers keep pinch zoom:
//     it is a page for other people, not the app.

export const APP_ROOT_TOUCH_ACTION = "pan-x pan-y";
export const SITE_ROOT_TOUCH_ACTION = "manipulation";

export const withoutCssComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every `touch-action` value written in a rule whose selector is exactly `selector` (comments ignored). */
export function touchActionsOf(css: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bodies = [...withoutCssComments(css).matchAll(new RegExp(`(?:^|})\\s*${escaped}\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[1]);
  return bodies.flatMap((body) => [...body.matchAll(/touch-action:\s*([^;]+);/g)].map((m) => m[1].trim()));
}

/** Whether `css` says either root rule anywhere outside a comment (for pages that carry their own CSS). */
export const hasTapRule = (css: string): boolean =>
  [APP_ROOT_TOUCH_ACTION, SITE_ROOT_TOUCH_ACTION].some((value) => new RegExp(`touch-action:\\s*${value}\\s*;`).test(withoutCssComments(css)));
