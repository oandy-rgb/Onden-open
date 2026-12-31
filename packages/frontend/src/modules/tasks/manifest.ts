import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Things to do: on their own or as checkbox lines in notes, with a day to do them, a deadline, repeats and reminders.",
  blurb: "Things to do, with deadlines and reminders",
  manifest: {
    adds: [
      { kind: "page", text: "The Schedule page, with a day to do each task, a deadline, repeats and reminders." },
      { kind: "command", text: "Checkbox lines ending in {{task}} in your notes become tasks." },
    ],
    notes: "Tasks you add, and the checkbox lines you mark as tasks in your notes.",
    network: null,
  },
};

export default declaration;
