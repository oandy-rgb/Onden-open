import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Publish the notes of chosen spaces as a website, with pages, layout and design. Asks once before it starts.",
  blurb: "Publish a space's notes as a website",
  confirm: "The website publishes the notes in the spaces you choose to the public web, where anyone with the link can read them.",
  manifest: {
    adds: [
      { kind: "page", text: "The Website page: pages, layout and design." },
      { kind: "command", text: "Publish a note from the note menu." },
    ],
    notes: "Only the notes in spaces you turn publishing on for; nothing is published by itself.",
    network: "Publishes the notes in the spaces you choose to the public web, where anyone with the link can read them.",
  },
};

export default declaration;
