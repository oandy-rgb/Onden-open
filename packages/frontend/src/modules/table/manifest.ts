import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  manifest: {
    adds: [
      { kind: "view", text: "A Table layout for the views of a tag, and of a note with sub-notes." },
    ],
    notes: "Only the notes of tags, and the sub-notes of notes, you show as a table.",
    network: null,
  },
};

export default declaration;
