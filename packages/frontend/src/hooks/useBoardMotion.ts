import { useCallback, useEffect, useRef, type RefObject } from "react";
import { titleCanvasPx } from "../lib/cardDisplay";
import { BOARD_MOVING_ATTR, type BoardZoomStore } from "../lib/boardZoom";

/** After the last move event, this long without another means the camera has stopped (a glide's frames and a
 *  wheel turn's repeats are separate move events). */
const SETTLE_AFTER_MS = 60;

/**
 * What the board does while the camera moves, decided here and nowhere else:
 *  - the container is marked `data-board-moving`, which lifts the viewport onto its own compositor layer
 *    (KnowledgeWorkspace.css) so panning does not repaint every card and line;
 *  - the live zoom goes to `--ac-board-zoom` (and `--ac-title-only-size`) on the container, never through React;
 *  - when the camera stops, the mark comes off (the browser redraws crisp at the new scale) and the settled zoom
 *    is published once, which is the only moment cards may change how they are drawn.
 *
 * Wire `onMoveStart` / `onMove` / `onMoveEnd` into React Flow next to the camera's own handlers.
 */
export function useBoardMotion(wrapRef: RefObject<HTMLElement | null>, store: BoardZoomStore) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = useRef(store.get());

  const writeLive = useCallback((zoom: number) => {
    live.current = zoom;
    const style = wrapRef.current?.style;
    style?.setProperty("--ac-board-zoom", String(zoom));
    style?.setProperty("--ac-title-only-size", `${titleCanvasPx(zoom)}px`);
  }, [wrapRef]);
  const cancel = () => { if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; } };
  const moving = useCallback(() => {
    cancel();
    wrapRef.current?.setAttribute(BOARD_MOVING_ATTR, "");
  }, [wrapRef]);
  const settleSoon = useCallback(() => {
    cancel();
    timer.current = setTimeout(() => {
      timer.current = null;
      wrapRef.current?.removeAttribute(BOARD_MOVING_ATTR);
      store.set(live.current);
    }, SETTLE_AFTER_MS);
  }, [wrapRef, store]);

  useEffect(() => cancel, []);

  /** The container may mount after the first zoom is known: give it the variable. */
  const syncLive = useCallback((zoom: number) => { writeLive(zoom); store.set(zoom); }, [writeLive, store]);

  const onMoveStart = useCallback((_e: unknown, viewport: { zoom: number }) => { writeLive(viewport.zoom); moving(); }, [writeLive, moving]);
  const onMove = useCallback((_e: unknown, viewport: { zoom: number }) => { writeLive(viewport.zoom); moving(); }, [writeLive, moving]);
  const onMoveEnd = useCallback((_e: unknown, viewport: { zoom: number }) => { writeLive(viewport.zoom); settleSoon(); }, [writeLive, settleSoon]);
  return { onMoveStart, onMove, onMoveEnd, syncLive };
}
