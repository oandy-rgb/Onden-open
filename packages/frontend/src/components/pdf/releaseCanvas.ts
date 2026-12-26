/** Takes a picture's canvas off the page and frees its pixels at once, without waiting for the garbage collector. */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.remove();
  canvas.width = 0;
  canvas.height = 0;
}
