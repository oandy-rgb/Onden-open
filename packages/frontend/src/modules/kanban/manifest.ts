import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Show a tag's notes, or a note's sub-notes, as cards in columns, one per value of a field, and drag them between columns.",
  whereToOpen: "On a note or a tag page, press ＋ (Add a view) in the row of tabs and choose Board.",
  manifest: {
    adds: [
      { kind: "view", text: "A Board layout for the views of a tag, and of a note with sub-notes, one column per value of a field." },
    ],
    notes: "Only the notes of tags, and the sub-notes of notes, you show as a board; dragging a card changes that field.",
    network: null,
  },
};

export default declaration;
