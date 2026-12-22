import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  confirm: "AI is off until you say yes. Once on, you can give an AI role access to your notes through MCP, or add your own API key so the server can ask a model for suggestions. Anything an AI wants to change waits for your decision.",
  manifest: {
    adds: [
      { kind: "command", text: "An AI tab in the note's info panel, @-mentions, and “Hand to AI” on selected text." },
      { kind: "page", text: "AI roles and API keys in Settings; AI suggestions wait in the inbox for your decision." },
    ],
    notes: "An AI can read the notes its role may read, only after you create the role.",
    network: "Reaches the AI service you set up with your own key, or your own AI client over MCP.",
  },
};

export default declaration;
