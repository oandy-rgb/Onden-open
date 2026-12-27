// Which path may be sent how much: the one table. nginx states the same sizes for a person's request (docker/nginx/nginx.conf
// client_max_body_size); the backend holds a request that did not come through it to them (services/requestLimits.ts), and a
// temporary session to them too (services/participantSessions.ts).

import { MAX_MEDIA_REQUEST_BYTES, MAX_REQUEST_BYTES } from "@onden/markdown";

/** The routes that take a whole workspace: they check the length and the disk themselves before reading it. */
const WHOLE_WORKSPACE = new Set(["/api/backup/restore/upload", "/api/snapshot"]);
/** A joined device giving the server a file (routes/peer.ts). */
const DEVICE_MEDIA = /^\/api\/peer\/media\/[^/]+$/;

/** The most bytes a request's body may hold — or null where the route takes a whole workspace and judges it itself. */
export function requestBodyCap(path: string, method: string): number | null {
  if (method === "POST" && WHOLE_WORKSPACE.has(path)) return null;
  if ((method === "POST" && path === "/api/media") || (method === "PUT" && DEVICE_MEDIA.test(path))) return MAX_MEDIA_REQUEST_BYTES;
  return MAX_REQUEST_BYTES;
}
