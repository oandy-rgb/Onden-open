import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  manifest: {
    adds: [
      { kind: "page", text: "A Review page with the cards due today." },
      { kind: "schedule", text: "Each card gets a review schedule (FSRS), kept on the note." },
    ],
    notes: "Only notes and paragraphs you make cards.",
    network: null,
  },
};

export default declaration;
