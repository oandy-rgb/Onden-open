import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  description: "Subscribe to sites and blogs, read new articles, and save the ones worth keeping as notes. Asks once before it starts.",
  blurb: "Follow sites and read new articles",
  confirm: "RSS makes the server visit the websites you subscribe to, on a schedule, to fetch new articles.",
  manifest: {
    adds: [
      { kind: "page", text: "The Reading page: your feeds and their new articles." },
      { kind: "schedule", text: "Checks each feed for new articles, every 60 minutes by default." },
      { kind: "import", text: "OPML import and export of your subscriptions." },
    ],
    notes: "Makes a note for each article you save; saves quotes into the notes you pick.",
    network: "Fetches the feeds you subscribe to, and an article's page when you load its full text.",
  },
};

export default declaration;
