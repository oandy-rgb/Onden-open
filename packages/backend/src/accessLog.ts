// Who came in, and what was refused: the server's security records. One owner,
// so a route never writes its own. Every record goes through logger.ts, which
// adds the time and keeps it one line with no email or credential in it.
//
//   [http]  one line per request: method, path (never the query), status, time, the client's address and who asked.
//           A refusal (401, 403, 429, or a sign-in program's redirect that carries an error) is a warning.
//   [auth]  an account created, a session started (that is a successful sign-in, by whichever way) and ended. A failed
//           sign-in is the request's own [http] warning.
import type { MiddlewareHandler } from "hono";
import { clientAddress } from "./authClientIp.js";
import { log, type LogFields, type LogLevel } from "./logger.js";
import { actorRef, type ActorCtx, type PeerCtx } from "./types.js";

// X-Real-IP is what the proxy says; without the proxy a client writes it itself, so only the shape of an address is taken.
const ADDRESS = /^[0-9a-fA-F.:]{2,45}$/;
const addressField = (headers: Headers | undefined): LogFields => {
  const from = headers && clientAddress(headers);
  return from && ADDRESS.test(from) ? { ip: from } : {};
};

/** Who asked: the actor (types.ts actorRef), or an added device by its row. */
const whoFields = (actor: ActorCtx | null | undefined, peer?: PeerCtx | null): LogFields => {
  if (peer) return { peer: peer.peerId };
  return actor ? actorRef(actor) : {};
};

/** A request's path as one part of a line: a space in the decoded path would read as the next part. */
export const linePath = (path: string): string => path.replace(/\s/g, (s) => encodeURIComponent(s));

const isRefusal = (path: string, status: number, location: string | null): boolean =>
  status === 401 || status === 403 || status === 429
  // A sign-in through another site fails as a redirect, not as a status.
  || (path.startsWith("/api/auth/") && location !== null && /[?&]error=/.test(location));

/** Mounted before every guard, so what a guard refuses is recorded too. /health is skipped (a readiness probe every few
 *  seconds would drown the rest), and so are CORS preflights. */
export const requestLog: MiddlewareHandler<{ Variables: { actor: ActorCtx | null; peer?: PeerCtx | null } }> = async (c, next) => {
  if (c.req.path === "/health" || c.req.method === "OPTIONS") return next();
  const start = Date.now();
  await next();
  const level = isRefusal(c.req.path, c.res.status, c.res.headers.get("location")) ? "warn" : "info";
  log[level]("http", `${c.req.method} ${linePath(c.req.path)} ${c.res.status} ${Date.now() - start}ms`, {
    ...addressField(c.req.raw.headers), ...whoFields(c.get("actor"), c.get("peer")),
  });
};

type HookContext = { path?: string; headers?: Headers } | null | undefined;
type AuthRow = { id: string; userId?: unknown };

const authRecord = (event: string, userId: unknown, context: HookContext): void => {
  log.info("auth", event, {
    user: String(userId),
    ...(context?.path ? { via: context.path } : {}),
    ...addressField(context?.headers),
  });
};

/** better-auth's database hooks that record the account and session events (auth.ts adds them to its own). */
export const authRecords = {
  userCreated: async (user: AuthRow, context: HookContext) => authRecord("account created", user.id, context),
  sessionStarted: async (session: AuthRow, context: HookContext) => authRecord("signed in", session.userId, context),
  sessionEnded: async (session: AuthRow, context: HookContext) => authRecord("session ended", session.userId, context),
};

/** better-auth's own messages, through our logger. Its arguments are often what was submitted, so only an Error is kept —
 *  which the library also passes as the message itself. */
export function authLibraryLog(level: LogLevel, message: string | Error, ...args: unknown[]): void {
  const err = [message, ...args].find((a) => a instanceof Error);
  log[level]("auth", message instanceof Error ? "sign-in library error" : message, err ? { err } : undefined);
}
