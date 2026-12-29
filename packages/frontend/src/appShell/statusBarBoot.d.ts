/** What the status-bar rule reads from the window. Widths and heights are CSS px. */
export interface StatusBarFacts {
  /** `(display-mode: standalone)`: an installed web app, which always has the status bar showing. */
  standalone: boolean;
  /** Samsung Internet, by its name in the user agent. */
  samsung: boolean;
  /** A Chromium browser on Android. */
  android: boolean;
  /** An element is in full screen (Fullscreen API: presentation mode, a video, zen). */
  fullscreen: boolean;
  width: number;
  /** The window's height; while typing, the tallest one seen at this width. */
  height: number;
  /** `screen.width` / `screen.height`, as the browser gives them (some turn with the device, some stay portrait). */
  screenWidth: number;
  screenHeight: number;
}
export function assumedInsets(f: StatusBarFacts): { top: 0 | 24; bottom: 0 | 16 };
export function watchStatusBar(rule: typeof assumedInsets): void;
