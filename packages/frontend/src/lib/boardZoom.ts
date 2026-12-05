import { createContext, useContext, useSyncExternalStore } from "react";

/**
 * The whiteboard's zoom, as the cards see it.
 *
 * Two values, on purpose:
 *  - the live zoom is a CSS variable (`--ac-board-zoom`) on the board's container, written by `useBoardMotion` at
 *    every frame of a pan or zoom. Styles that scale continuously (title size, section headings) calc() with it,
 *    so no card is re-rendered per frame.
 *  - the settled zoom is this store. It changes once, when the camera has stopped, so a card re-renders only when
 *    the discrete result it reads (`useBoardZoom(select)`: titles only? section only?) is different.
 */
export type BoardZoomStore = {
  get(): number;
  set(zoom: number): void;
  subscribe(listener: () => void): () => void;
};

export function createBoardZoomStore(initial = 1): BoardZoomStore {
  let zoom = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => zoom,
    set(next) {
      if (next === zoom) return;
      zoom = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

/** Outside a board (a card drawn alone) the zoom is 1: full size. */
export const BoardZoomContext = createContext<BoardZoomStore>(createBoardZoomStore());

/** Read something derived from the settled zoom. `select` must return a primitive (boolean, band) so an
 *  unchanged result costs no render. */
export function useBoardZoom<T>(select: (zoom: number) => T): T {
  return useBoardZoomOf(useContext(BoardZoomContext), select);
}

/** The same read from a store held directly: for the board itself, which draws the Provider and so cannot read
 *  it from context (above its own Provider, the context is the default store, stuck at 1). */
export function useBoardZoomOf<T>(store: BoardZoomStore, select: (zoom: number) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.get()), () => select(1));
}

/** The "camera is moving" mark on the container (hooks/useBoardMotion writes it and the live `--ac-board-zoom`). */
export const BOARD_MOVING_ATTR = "data-board-moving";
