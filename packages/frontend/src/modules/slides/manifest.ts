import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  manifest: {
    adds: [
      { kind: "command", text: "「Slides」 in the note menu plays a note full screen." },
      { kind: "command", text: "「Export as slides (PPTX)」 saves a note's slides as a PowerPoint file." },
      { kind: "view", text: "A Slides tab on a note shows its text as slides." },
    ],
    notes: "Reads the notes you play.",
    network: null,
  },
};

export default declaration;
