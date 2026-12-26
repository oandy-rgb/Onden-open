import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Lay notes out as cards on a board: arrange and connect them, draw on it, and give a tag a board of its notes.",
  whereToOpen: "On a note or a tag page, press ＋ (Add a view) in the row of tabs and choose Canvas.",
  manifest: {
    adds: [
      { kind: "page", text: "Boards under Notes: notes as cards, with connections and drawing." },
    ],
    notes: "Only the notes you put on a board.",
    network: null,
  },
};

export default declaration;
