import r1 from "./r1-covered.mjs";
import r2 from "./r2-overlap.mjs";
import r3 from "./r3-truncated.mjs";
import r4 from "./r4-scroll-end.mjs";
import r5 from "./r5-hover-shift.mjs";
import r6 from "./r6-hscroll.mjs";
import r7 from "./r7-tap-target.mjs";
import r8 from "./r8-align.mjs";
import r9 from "./r9-sticky-hover.mjs";
import r10 from "./r10-list-over-content.mjs";
import r11 from "./r11-split-pane-clip.mjs";
import r12 from "./r12-overlay-outside-window.mjs";
import r13 from "./r13-overlay-narrower-than-content.mjs";
import r14 from "./r14-baseline.mjs";
import r15 from "./r15-clipped-control.mjs";
import r16 from "./r16-docked-at-rest.mjs";
import r17 from "./r17-shell-chrome.mjs";
import r18 from "./r18-short-scroller.mjs";
import r19 from "./r19-focus-ring.mjs";
import r20 from "./r20-forced-state.mjs";
import r21 from "./r21-touch-focus-ring.mjs";
import r22 from "./r22-phone-one-row.mjs";
import r30 from "./r30-phone-look.mjs";

/** Every rule: { id, name, severity (1 broken · 2 hard to use · 3 off by a pixel or two), when?(viewport), run(page, ctx) }. */
// R9 is last because it taps rows: a tap may leave a sheet open, and a rule after it would measure that sheet, not the screen.
export const RULES = [r1, r2, r3, r4, r5, r6, r7, r8, r10, r11, r12, r13, r14, r15, r16, r17, r18, r19, r20, r21, r22, r30, r9];
