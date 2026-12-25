import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  confirm: "A note or an AI answer can then hold a small program that you run by pressing a button. It runs in a closed box: it cannot read your notes or use the network.",
  manifest: {
    adds: [
      { kind: "view", text: "A Run button on explainer blocks, in a note's reading view and in AI answers." },
    ],
    notes: "Reads no notes. A program sees only what is written in it and what you set on its controls.",
    network: null,
  },
};

export default declaration;
