import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Spaced repetition: turn notes into cards and review them on schedule (FSRS).",
  blurb: "Turn notes into cards and review them on schedule",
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
