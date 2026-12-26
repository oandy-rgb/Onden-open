import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Show a tag's notes, or a note's sub-notes, as rows with a column per field; edit values in place and group rows by a field.",
  whereToOpen: "On a note or a tag page, press ＋ (Add a view) in the row of tabs and choose Table.",
  manifest: {
    adds: [
      { kind: "view", text: "A Table layout for the views of a tag, and of a note with sub-notes." },
    ],
    notes: "Only the notes of tags, and the sub-notes of notes, you show as a table.",
    network: null,
  },
};

export default declaration;
