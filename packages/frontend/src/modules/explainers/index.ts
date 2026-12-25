// Interactive explainers (frontend) — the module library's switch, the twin of backend modules/explainers. The block
// itself is core code (components/explainer), downloaded when a program is first shown; the reading view and AI answers
// ask for the "explainer" shell feature, never for this module by id. Off, a block is an ordinary code block.
import { SquarePlay } from "lucide-react";
import type { FrontendModule } from "../types";

export const explainersModule: FrontendModule = {
  id: "explainers",
  shellFeature: "explainer",
  library: {
    title: "Interactive explainers",
    description: "Small programs in a note or an AI answer: step through an algorithm, drag a slider, run a simulation. They can't read your notes or reach the network, and each runs only when you press Run.",
    Icon: SquarePlay,
    group: { id: "reading", order: 4 },
    blurb: "Programs you can run inside a note",
    blurbOff: "Off. Programs show as code",
  },
};
