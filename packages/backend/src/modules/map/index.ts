import type { ModuleDefinition } from "../types.js";
import mapRouter from "./routes.js";

// The map (issue #2511): one page that draws every place the reader can read, wherever the note is — a diary day, a
// task's note, any note. A function, not a view: a view only sees under its own folder (docs/agents/decisions-ui.md).
//
// Off until the owner turns it on, in new and existing workspaces alike (owner, 2026-12-08). The module library has
// one way for "off until the owner says yes": `confirmOnce` (services/workspaceModules.ts); the yes is asked once.
// Reads only: the places are a note attribute written by the core (`_place`, @onden/markdown place.ts), so turning
// the map off hides the page and keeps every place.
export const mapModule: ModuleDefinition = {
  id: "map",
  routePrefixes: ["/api/map"],
  registerRoutes: (app) => {
    app.route("/api/map", mapRouter);
  },
  library: { confirmOnce: true },
};
