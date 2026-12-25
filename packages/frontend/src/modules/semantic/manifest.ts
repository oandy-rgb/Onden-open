import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Find notes by meaning when you search, not just matching words, and suggest links between related notes on a board. Needs the local embedding model on the server, which is heavy to run. Asks once before it starts.",
  blurb: "Find notes by meaning, not just words",
  confirm: "Semantic search uses an AI model on the server to read all your notes and find related ones. It is heavy to run and costs computing fees, so it only starts after you say yes.",
  manifest: {
    adds: [
      { kind: "schedule", text: "Prepares the notes you already have when you turn it on, then each note again when it changes." },
      { kind: "command", text: "Notes found by meaning after the exact matches in search, related-note suggestions on boards, and search by meaning for agents." },
    ],
    notes: "Reads every note in the workspace to index it.",
    network: "Runs a model on the server, which the owner downloads in Settings; your notes are not sent to another service.",
  },
};

export default declaration;
