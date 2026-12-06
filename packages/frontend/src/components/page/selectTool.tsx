import { SquareDashedMousePointer } from "lucide-react";
import type { InkToolEntry } from "../InkToolbar";

/** The toolbar's 「選取」 tool on a handwriting page: drag a frame over an area, then copy what is in it
 *  (strokes, text boxes, pictures) and paste it on any handwriting page or board. */
export const SELECT_TOOL: InkToolEntry<"select"> = {
  id: "select",
  label: "Select",
  icon: <SquareDashedMousePointer size={16} />,
  hint: "Drag a frame over an area, then copy it to paste on any handwriting page or board",
};
