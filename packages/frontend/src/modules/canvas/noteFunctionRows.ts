import { PenTool } from "lucide-react";
import { t } from "../../lib/i18n";
import { displayTitle } from "../../lib/noteLabel";
import type { NoteFunctionEnv, NoteFunctionRow } from "../types";

/** The boards this note is a card on, each opening its board. Not on any board, nothing. */
export default function canvasNoteFunctionRows({ node, canvasMemberships, nav }: NoteFunctionEnv): NoteFunctionRow[] {
  const boards = canvasMemberships.filter((m) => m.node_id === node.id);
  if (boards.length === 0) return [];
  // Opens the board; the card is not selected on it yet.
  const entries = boards.map((board) => ({ text: displayTitle(board.canvas_title), run: () => nav.openCanvas(board.canvas_id) }));
  return [{ id: "canvas", related: { Icon: PenTool, name: t("Canvas"), entries } }];
}
