// What a server takes from one request and from one person (#2053, ASVS V2.4.1). Both are far above ordinary use and
// apply only to a server (deviceKind() === null): the desktop app and the browser version are one person's own computer,
// where nothing stands between them and their own files. app.ts installs the middlewares.
//
//   • a request body is at most what the proxy lets through on that path (requestBodyCap.ts), so a connection that does not come through the proxy gets no more → 413 body_too_large;
//   • one person writes at most PERSON_WRITES_PER_MINUTE times a minute → 429 rate_limited + Retry-After. The app keeps a
//     refused write and sends it again (frontend classifyWriteFailure: "retryable"), and a refusal spends no idempotency key.
//
// Reads are not counted. The counter is in this process's memory (one per instance, empty after a restart).

import { MAX_REQUEST_BYTES } from "@onden/markdown";
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { CodedStatusError } from "../statusError.js";
import type { ActorCtx } from "../types.js";
import { InMemoryRateLimiter } from "./agentTools/index.js";
import { deviceKind } from "./deviceKind.js";
import { requestBodyCap } from "./requestBodyCap.js";

/** 300 a second for a whole minute: an offline queue or an import sends one request after another, each a database
 *  transaction (measured 2026-12-26 in one process on PGlite: about 130 small writes a second, 30 note creations); a
 *  script in a loop with many connections goes past it. */
const PERSON_WRITES_PER_MINUTE = 18_000;

const writes = new InMemoryRateLimiter(60_000, PERSON_WRITES_PER_MINUTE);

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** After the actor is resolved, before anything is written. Past the ceiling: RateLimitError, nothing counted. */
export const personWriteLimit: MiddlewareHandler<{ Variables: { actor: ActorCtx | null } }> = async (c, next) => {
  const actor = c.get("actor");
  if (actor && WRITE_METHODS.has(c.req.method) && deviceKind() === null) await writes.check(`write:${actor.id}`);
  return next();
};

const generalBodyLimit = bodyLimit({
  maxSize: MAX_REQUEST_BYTES,
  onError: () => { throw new CodedStatusError(413, "body_too_large", "request body too large"); },
});

/** The two places a body is taken before the sign-in guard: the auth routes (answered there) and an invite claim (read to
 *  resolve who it is). The one answer both checks below ask, so such a body is held to the size once, before it is read. */
const bodyTakenBeforeSignIn = (path: string): boolean => path.startsWith("/api/auth/") || path === "/api/invites/claim";

/** Hold a request to the general size, where that is its cap (requestBodyCap) and the route has no check of its own at it
 *  (a device's push, routes/peer.ts). A body of unstated length is read here and the request object rebuilt. */
const holdToGeneralSize: MiddlewareHandler = async (c, next) =>
  deviceKind() !== null || requestBodyCap(c.req.path, c.req.method) !== MAX_REQUEST_BYTES || c.req.path === "/api/peer/push"
    ? next() : generalBodyLimit(c, next);

/** app.ts runs this before the bearer middleware, which remembers the request object. */
export const preSignInSizeLimit: MiddlewareHandler = async (c, next) =>
  bodyTakenBeforeSignIn(c.req.path) ? holdToGeneralSize(c, next) : next();

/** After the sign-in guard, so a caller who is not allowed in is refused without the body being read. A body taken before
 *  sign-in was checked there and has been read since (a second check would read a used stream). */
export const requestSizeLimit: MiddlewareHandler = async (c, next) =>
  bodyTakenBeforeSignIn(c.req.path) ? next() : holdToGeneralSize(c, next);
