import { useCallback, useEffect, useState } from "react";
import { observeSize } from "../lib/observeSize";
import { paneSizeOf, type PaneSize } from "../lib/paneSize";

/** A pane's size class (lib/paneSize.ts), measured on the pane's own root element: put `ref` on it. `phoneShell` is
 *  the window's one answer ("is this the phone layout"), which the caller already has; asking it here too would
 *  be a second window query per pane. The pane's
 *  root is also the CSS container (`container-name: pane`), so the stylesheet and this class read the same box.
 *  Re-renders only when the class changes, not on every pixel of a divider drag. Where nothing can be observed
 *  (jsdom) the width stays unknown and the class follows the window alone. */
export function usePaneSize(phoneShell: boolean): { ref: (element: HTMLElement | null) => void; size: PaneSize } {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  const ref = useCallback((el: HTMLElement | null) => setElement(el), []);
  useEffect(() => {
    if (!element) return;
    // The content box is what a container query measures; the observer reports it once as soon as it starts.
    return observeSize(element, (entries) => {
      const box = entries[entries.length - 1]?.contentRect;
      if (box) setWidth(box.width);
    });
  }, [element]);
  return { ref, size: paneSizeOf(width, phoneShell) };
}
