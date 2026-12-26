import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Show a tag's notes, or a note's sub-notes, on a month calendar by one of their date fields.",
  whereToOpen: "On a note or a tag page, press ＋ (Add a view) in the row of tabs and choose Calendar.",
  manifest: {
    adds: [
      { kind: "view", text: "A Calendar layout for the views of a tag, and of a note with sub-notes, by a date field." },
    ],
    notes: "Only the notes of tags, and the sub-notes of notes, you show on a calendar.",
    network: null,
  },
};

export default declaration;
