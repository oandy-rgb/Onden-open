import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  manifest: {
    adds: [
      { kind: "view", text: "A Cards layout for the views of a tag, and of a note with sub-notes, with a cover image." },
    ],
    notes: "Only the notes of tags, and the sub-notes of notes, you show as cards.",
    network: null,
  },
};

export default declaration;
