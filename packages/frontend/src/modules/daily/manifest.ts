import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  manifest: {
    adds: [
      { kind: "page", text: "The Journal panel on the Tasks page (a page of its own while Tasks is off): a note for each day." },
      { kind: "command", text: "Quick captures and agenda tasks with no other place land on the day's note." },
    ],
    notes: "Makes one note per day, when you open or write to that day.",
    network: null,
  },
};

export default declaration;
