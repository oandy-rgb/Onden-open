import { Underline } from "lucide-react";
import type { InkToolEntry } from "../InkToolbar";

/** The toolbar's 「劃線」 tool on a note's PDF pages (PdfMarkLayer): drag over the text, then mark it; tap a mark for what
 *  can be done with it. Its own tool (not a key held with the mouse) so a finger and a pen can use it. */
export const MARK_TOOL: InkToolEntry<"mark"> = {
  id: "mark",
  label: "Mark",
  icon: <Underline size={16} />,
  hint: "Drag over the text, then mark it. Tap a mark to remove it or make it a card",
};
