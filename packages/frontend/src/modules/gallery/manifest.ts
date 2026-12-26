import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Show a tag's notes, or a note's sub-notes, as a grid of cards with a cover image.",
  whereToOpen: "On a note or a tag page, press ＋ (Add a view) in the row of tabs and choose Cards.",
  manifest: {
    adds: [
      { kind: "view", text: "A Cards layout for the views of a tag, and of a note with sub-notes, with a cover image." },
    ],
    notes: "Only the notes of tags, and the sub-notes of notes, you show as cards.",
    network: null,
  },
};

export default declaration;
