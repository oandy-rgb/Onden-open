import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  manifest: {
    adds: [
      { kind: "page", text: "The Tasks page, with a day to do each task, a deadline, repeats and reminders." },
      { kind: "command", text: "Checkbox lines ending in {task} in your notes become tasks." },
    ],
    notes: "Tasks you add, and the checkbox lines you mark as tasks in your notes.",
    network: null,
  },
};

export default declaration;
