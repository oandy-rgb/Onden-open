import { PenTool } from "lucide-react";
import { fillLine, listLine } from "../../lib/noteLine";
import { t, tn } from "../../lib/i18n";
import { displayTitle } from "../../lib/noteLabel";
import type { NoteFunctionEnv, NoteFunctionRow } from "../types";

/** The boards this note is a card on, as a sentence whose names open them. Not on any board, nothing. */
export default function canvasNoteFunctionRows({ node, canvasMemberships, nav }: NoteFunctionEnv): NoteFunctionRow[] {
  const boards = canvasMemberships.filter((m) => m.node_id === node.id);
  if (boards.length === 0) return [];
  return [{
    id: "canvas",
    Icon: PenTool,
    name: t("Canvas"),
    related: true,
    status: tn("On 1 whiteboard", "On {n} whiteboards", boards.length),
    // Opens the board; the card is not selected on it yet.
    line: fillLine("Also on the whiteboard {boards}.", listLine(boards.map((board) => ({ text: displayTitle(board.canvas_title), run: () => nav.openCanvas(board.canvas_id) })))),
  }];
}
