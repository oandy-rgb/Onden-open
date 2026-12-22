import { createContext, useContext } from "react";
import type { Canvas } from "../lib/api";
import { useActiveCanvas, useSelectedId } from "../lib/appStore";

export const BoardPane = createContext<{
  canvas: Canvas | null;
  selectedId: string | null;
  current: () => Canvas | null;
  open: (id: string | null) => void;
} | null>(null);

export function useBoardPane() {
  const pane = useContext(BoardPane);
  const active = useActiveCanvas();
  const selected = useSelectedId();
  return { pane, canvas: pane ? pane.canvas : active, selectedId: pane ? pane.selectedId : selected };
}
