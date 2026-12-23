// Signing an AI program in (docs/architecture/proposals/ai-sign-in-2026-12-23.md). Two halves:
//   /authorize, /token, /register, /device_authorization   the program's, public (app.ts), rate limited per address
//                                                          (at /token a secret the server holds has a limit of its own)
//   /requests/read, /requests/answer                       the consent page's, the signed-in owner only
// Every rule is in services/aiSignIn.ts and services/aiSignInConsent.ts.
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { ConnectChoice } from "@onden/contract";
import { assertMayReachOut } from "../spine/authority.js";
import { requireActor } from "../spine/mutate.js";
import { callerAddress, exchangeToken, OAuthRefusal, registerClient, startAuthorization, startDeviceAuthorization } from "../services/aiSignIn.js";
import { answerRequest, describeRequest } from "../services/aiSignInConsent.js";
import { InMemoryRateLimiter, RateLimitError } from "../services/agentTools/index.js";
import type { ActorCtx } from "../types.js";
import { parseBody, parseQuery, readShortBody } from "./params.js";

const signInLimiter = new InMemoryRateLimiter(60_000);
const PER_MINUTE = { register: 10, authorize: 20, token: 60 } as const;
const MAX_BODY_CHARS = 8 * 1024;

type Ctx = Context<{ Variables: { actor: ActorCtx | null } }>;
const router = new Hono<{ Variables: { actor: ActorCtx | null } }>();

const from = (c: Ctx) => callerAddress(c.req.raw.headers);
const count = (limit: keyof typeof PER_MINUTE, who: string) => signInLimiter.check(`${limit}:${who}`, PER_MINUTE[limit]);

/** A program's endpoint: never cached, refusals in OAuth's own shape. */
async function answer(c: Ctx, run: () => Promise<Response>): Promise<Response> {
  c.header("Cache-Control", "no-store");
  try {
    return await run();
  } catch (error) {
    if (error instanceof RateLimitError) return c.json({ error: "slow_down" }, 429, { "Retry-After": String(error.retryAfterSeconds) });
    if (error instanceof OAuthRefusal) return c.json({ error: error.error, error_description: error.message }, error.status as 400 | 503);
    throw error;
  }
}

/** One counted against the caller's address before anything is done. /token counts for itself (exchangeToken). */
const limited = (c: Ctx, limit: keyof typeof PER_MINUTE, run: () => Promise<Response>) =>
  answer(c, async () => { await count(limit, from(c)); return run(); });

/** No parameter of OAuth holds a NUL, and the database cannot store one. */
function textOnly(params: Record<string, string>): Record<string, string> {
  if (Object.values(params).some((value) => value.includes("\0"))) throw new OAuthRefusal("invalid_request", "a parameter holds a NUL character");
  return params;
}

async function bodyText(c: Ctx): Promise<string> {
  const text = await readShortBody(c, MAX_BODY_CHARS);
  if (text === null) throw new OAuthRefusal("invalid_request", "the request is too large");
  return text;
}
/** A form body (RFC 6749). A parameter sent twice is refused, not resolved. */
async function form(c: Ctx): Promise<Record<string, string>> {
  const params = new URLSearchParams(await bodyText(c));
  if (new Set(params.keys()).size !== [...params.keys()].length) throw new OAuthRefusal("invalid_request", "a parameter is repeated");
  return textOnly(Object.fromEntries(params));
}

router.get("/authorize", (c) => {
  // Reading a program's published description is a fetch: not for a temporary session. Asked here, before anything else.
  assertMayReachOut(c.get("actor"));
  return limited(c, "authorize", async () => c.redirect(await startAuthorization(textOnly(parseQuery(c, z.record(z.string(), z.string()))), from(c), c.get("actor")), 302));
});
router.post("/register", (c) => limited(c, "register", async () => {
  let body: unknown;
  try { body = JSON.parse(await bodyText(c)); } catch (error) {
    if (error instanceof OAuthRefusal) throw error;
    throw new OAuthRefusal("invalid_client_metadata", "the body must be JSON");
  }
  return c.json(await registerClient(body, from(c), c.get("actor")), 201);
}));
router.post("/device_authorization", (c) => limited(c, "authorize", async () => c.json(await startDeviceAuthorization(await form(c), from(c), c.get("actor")))));
router.post("/token", (c) => answer(c, async () => {
  let sent: Record<string, string>;
  // A body that cannot be read names no secret: it counts against the address like any stranger's call.
  try { sent = await form(c); } catch (error) { await count("token", `address:${from(c)}`); throw error; }
  return c.json(await exchangeToken(sent, (own) => count("token", own ? `held:${own}` : `address:${from(c)}`)));
}));

// Both take the request in the body, so which one is waiting does not end up in request logs.
const named = z.union([z.object({ id: z.string().uuid() }), z.object({ user_code: z.string().max(20) })]);
router.post("/requests/read", async (c) => c.json(await describeRequest(requireActor(c.get("actor")), await parseBody(c, named))));
router.post("/requests/answer", async (c) => {
  const { id, choice } = await parseBody(c, z.object({ id: z.string().uuid(), choice: z.looseObject({ allow: z.boolean() }) }));
  return c.json(await answerRequest(requireActor(c.get("actor")), id, choice as ConnectChoice));
});

export default router;
