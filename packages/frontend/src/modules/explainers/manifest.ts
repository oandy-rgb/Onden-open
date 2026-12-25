import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Small programs in a note or an AI answer: step through an algorithm, drag a slider, run a simulation. They can't read your notes or reach the network, and each runs only when you press Run.",
  blurb: "Programs you can run inside a note",
  blurbOff: "Off. Programs show as code",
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
