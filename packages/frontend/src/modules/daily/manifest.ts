import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "A note for each day, in the Schedule page's Journal panel (its own Journal page while Tasks is off). Quick captures and agenda tasks with no other place land on it.",
  blurb: "One note a day, with a timeline",
  manifest: {
    adds: [
      { kind: "page", text: "The Journal panel on the Schedule page (a page of its own while Tasks is off): a note for each day." },
      { kind: "command", text: "Quick captures and agenda tasks with no other place land on the day's note." },
    ],
    notes: "Makes one note per day, when you open or write to that day.",
    network: null,
  },
};

export default declaration;
