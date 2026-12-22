import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  manifest: {
    adds: [
      { kind: "command", text: "Import a SKILL.md as a skill note." },
    ],
    notes: "Notes with “Use as a skill” on become skills that your AI can use through MCP.",
    network: null,
  },
};

export default declaration;
