import type { ModuleDefinition } from "../types.js";

// Interactive explainers (互動講解): a ```explainer block in a note or an AI answer is a small program the reader can
// run. Everything about it is in the app (frontend lib/explainer: an interpreter in a worker); the server keeps only the
// switch. The note holds the program as ordinary text, so nothing here reads or writes data. A confirm-once module: off
// in every workspace until the owner agrees (docs/architecture/proposals/explainer-block-2026-12-24.md).
export const explainersModule: ModuleDefinition = {
  id: "explainers",
  // It has no routes; the prefix is what the module gate would close if it ever got one.
  routePrefixes: ["/api/explainers"],
  registerRoutes: () => {},
  library: { confirmOnce: true },
};
