import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Turn a note into a skill: choose “Use as a skill” in the note menu, and your AI can use it through MCP.",
  blurb: "Hand a note to AI as a way to do things",
  manifest: {
    adds: [
      { kind: "command", text: "Import a SKILL.md as a skill note." },
    ],
    notes: "Notes with “Use as a skill” on become skills that your AI can use through MCP.",
    network: null,
  },
};

export default declaration;
