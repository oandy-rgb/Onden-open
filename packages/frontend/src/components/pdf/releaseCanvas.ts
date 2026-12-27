/** Takes a picture's canvas off the page and frees its pixels at once, without waiting for the garbage collector. */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.remove();
  canvas.width = 0;
  canvas.height = 0;
}

/** The browser took the canvas's pixels (app in the background, graphics process restarted): it stays, blank. */
export const pixelsLost = (canvas: HTMLCanvasElement): boolean => canvas.getContext("2d")?.isContextLost?.() === true;
