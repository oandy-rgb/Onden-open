// The sharp pictures of PDF pages, of every open document together: canvas memory is the tab's, not a file's. A page that goes out of reach keeps its picture, so that
// coming straight back to it draws nothing, while all of them together are inside SHARP_BUDGET_PIXELS; past that the
// pictures of the pages farthest from the view go first. A picture whose page is wanted is never let go, whatever it costs.

/** All sharp pictures kept (24 MB, about ten slides on a phone). */
const SHARP_BUDGET_PIXELS = 6_000_000;

interface SharpPicture {
  pixels: number;
  /** Its page is on or near the screen. */
  wanted(): boolean;
  /** How far its page is from the middle of the view (lib/ink/pageDrawPlanStore.ts). */
  fromCentre(): number;
  /** Frees its pixels: the page no longer has it. */
  release(): void;
}

export interface SharpPictures {
  /** A page was given a picture. The returned function says it is gone (replaced, lost, or its page unmounted). */
  hold(picture: SharpPicture): () => void;
  /** A page stopped being wanted: let go of what no longer fits. */
  trim(): void;
}

export function createSharpPictures(budget = SHARP_BUDGET_PIXELS): SharpPictures {
  const held = new Set<SharpPicture>();
  const trim = () => {
    let pixels = 0;
    for (const picture of held) pixels += picture.pixels;
    if (pixels <= budget) return;
    const spare = [...held].filter((picture) => !picture.wanted()).sort((a, b) => b.fromCentre() - a.fromCentre());
    for (const picture of spare) {
      if (pixels <= budget) return;
      held.delete(picture);
      pixels -= picture.pixels;
      picture.release();
    }
  };
  return {
    hold(picture) {
      held.add(picture);
      trim();
      return () => { held.delete(picture); };
    },
    trim,
  };
}
