// The top inset to assume when an installed web app's window lies under the Android status bar but the browser reports `env(safe-area-inset-top)`
// as 0 (seen after a tablet's system update, issue #3051). head.ts copies both functions, as text, into an inline script in the pages' head, so
// that the answer is there before the first paint and costs the boot JS nothing. That is why this is plain JavaScript: the script runs before
// any module and can use nothing outside these two functions, the lib/ owners of window and navigator included.
// Types: statusBarBoot.d.ts. Comments stay outside the functions (a comment inside would change the script's hash in the CSP).
/* global window, document, navigator -- the head runs this text as it stands */

/**
 * CSS px to assume: 24 (an Android status bar is at least that) when an installed app's window spans the screen's width and leaves less than
 * 24 of its height unused, so has no room for the bar. In Samsung Internet the measurements alone decide: the owner's tablet runs it, its
 * screenshots show a page as tall as the screen, yet the rule stayed silent while it also asked for `display-mode: standalone` and Chrome's
 * vendor name (#3051, 2026-12-28; what that browser answers to those two has not been read). A tab there has the browser's own bars, so more
 * than 24 is unused.
 * Every other case is 0 and changes nothing, among them a three-button navigation bar (48 px unused), split and floating windows, and page
 * zoom (the width no longer equals the screen's; 2 px are allowed for rounding). The screen's height is the side of `screen` other than the
 * one the window spans, which holds whether or not the browser turns `screen` with the device.
 * @param {import("./statusBarBoot").StatusBarFacts} f
 */
export function assumedStatusBar(f) {
  if (f.fullscreen || !(f.samsung || (f.standalone && f.android))) return 0;
  const screenHeight = Math.abs(f.width - f.screenWidth) <= 2 ? f.screenHeight : Math.abs(f.width - f.screenHeight) <= 2 ? f.screenWidth : 0;
  return screenHeight && screenHeight - f.height < 24 ? 24 : 0;
}

/**
 * Keeps `--onden-assumed-safe-top` on <html> current; styles/chrome-heights.css uses it only while the browser's own inset is 0.
 * Android is told by `window.orientation` (Chromium builds it for Android alone, and "desktop site", which Android tablets may turn on,
 * rewrites the user agent but not this) plus the vendor, which leaves iOS's WebKit out. While a text field has focus the tallest height seen
 * at this width counts (the keyboard may have shrunk the window); otherwise the present one does, so entering split screen is noticed.
 * A window that changed while the app was in the background gets a `resize` when it comes back.
 * @param {typeof assumedStatusBar} rule
 */
export function watchStatusBar(rule) {
  const tallest = {};
  function update() {
    const fullscreen = !!document.fullscreenElement;
    const at = document.activeElement;
    const typing = !!at && (at.isContentEditable || /^(INPUT|TEXTAREA)$/.test(at.tagName));
    const width = window.innerWidth;
    let height = window.innerHeight;
    if (typing) height = Math.max(height, tallest[width] || 0);
    if (!fullscreen) tallest[width] = height;
    const px = rule({
      standalone: !!window.matchMedia && window.matchMedia("(display-mode: standalone)").matches,
      samsung: /SamsungBrowser/.test(navigator.userAgent),
      android: "onorientationchange" in window && navigator.vendor === "Google Inc.",
      fullscreen,
      width,
      height,
      screenWidth: window.screen.width,
      screenHeight: window.screen.height,
    });
    document.documentElement.style.setProperty("--onden-assumed-safe-top", px + "px");
  }
  update();
  window.addEventListener("resize", update);
  document.addEventListener("fullscreenchange", update);
}
