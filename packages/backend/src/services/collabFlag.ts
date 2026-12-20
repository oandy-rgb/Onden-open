import { config } from "../config.js";

/** The live-editing experiment is off unless the server is started with ONDEN_REALTIME_COLLAB=1. Read when the routes
 *  are mounted and when bootstrap is built, so a server that is not asked for it has no collab route and says nothing about it. */
export function collabEnabled(): boolean {
  return config.is("ONDEN_REALTIME_COLLAB", "1");
}
