import { config } from "../config.js";

/** The live-editing experiment is off unless the server is started with ONDEN_REALTIME_COLLAB=1. Read when the routes
 *  are mounted and when bootstrap is built, so a server that is not asked for it has no collab route and says nothing about it. */
export function collabEnabled(): boolean {
  return config.is("ONDEN_REALTIME_COLLAB", "1");
}

/** Whether the owner's devices may take part in this server's rooms (/api/peer/collab): its own switch, off unless ONDEN_PEER_COLLAB=1, and only with the
 *  rooms themselves on. */
export function peerCollabEnabled(): boolean {
  return collabEnabled() && config.is("ONDEN_PEER_COLLAB", "1");
}

/** Which merge engine the rooms use: B (Eg-walker, the default) or A (@codemirror/collab), with ONDEN_COLLAB_ENGINE=ot. */
export type CollabEngineKind = "ot" | "eg-walker";

export function collabEngineKind(): CollabEngineKind {
  return config.is("ONDEN_COLLAB_ENGINE", "ot") ? "ot" : "eg-walker";
}
