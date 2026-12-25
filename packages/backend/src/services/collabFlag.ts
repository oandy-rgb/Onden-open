import { config } from "../config.js";

/** The live-editing experiment is off unless the server is started with ONDEN_REALTIME_COLLAB=1. Read when the routes
 *  are mounted and when bootstrap is built, so a server that is not asked for it has no collab route and says nothing about it. */
export function collabEnabled(): boolean {
  return config.is("ONDEN_REALTIME_COLLAB", "1");
}

/** Which merge engine the rooms use: A (@codemirror/collab, the default) or B (Eg-walker, experiment), with ONDEN_COLLAB_ENGINE=eg-walker. */
export type CollabEngineKind = "ot" | "eg-walker";

export function collabEngineKind(): CollabEngineKind {
  return config.is("ONDEN_COLLAB_ENGINE", "eg-walker") ? "eg-walker" : "ot";
}
