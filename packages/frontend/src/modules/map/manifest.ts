import type { ModuleDeclaration } from "../types";

const declaration: ModuleDeclaration = {
  confirm: "Draws your notes' places on the map this server gives. Places are never published, and an AI does not get them by default.",
  manifest: {
    adds: [{ kind: "page", text: "A Map page." }],
    notes: "Reads places; writes nothing.",
    network: "Base map from this server only.",
  },
};

export default declaration;
