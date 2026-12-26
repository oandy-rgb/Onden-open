import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Play any note as slides, or have your AI outline a board or a tag's notes through MCP.",
  whereToOpen: "On a note, press ＋ (Add a view) in the row of tabs and choose Slides.",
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
