// The sign-in a person holds: how long it lasts, what ends it and what of it leaves the server. `auth.ts` spreads
// `sessionRules` into the sign-in library; the HTTP door (app.ts `/api/auth/*`) answers through `withoutSessionTokens`.
import { createAuthMiddleware } from "better-auth/api";

const DAY_SECONDS = 24 * 3600;

export const sessionRules = {
  // The library's own defaults, written down. The server's row lasts 7 days and a use moves it to 7 days from then, at
  // most once a day (so it stops after 6 to 7 idle days), with no upper limit while in use. The browser's cookie has its
  // own 7 days and is renewed only by an answer of /api/auth/*: a use through any other route (app.ts getCurrentActor)
  // moves the row and drops the new cookie, so a browser can be signed out 7 days after it signed in.
  session: { expiresIn: 7 * DAY_SECONDS, updateAge: DAY_SECONDS },
  // The library's routes that hand a provider's access token to the page, or add or remove a way of signing in on the
  // strength of the sign-in alone. The app calls none of them.
  disabledPaths: ["/get-access-token", "/refresh-token", "/account-info", "/link-social", "/unlink-account"],
  hooks: {
    // Signing in over a sign-in this browser already holds overwrites its cookie: end that one on the server too.
    after: createAuthMiddleware(async (ctx) => {
      const started = ctx.context.newSession?.session.token;
      if (!started) return;
      const held = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret);
      if (held && held !== started) await ctx.context.internalAdapter.deleteSession(held);
    }),
  },
};

/** A session's token reaches the browser only as its HttpOnly cookie: taken out of every JSON answer (the library
 *  repeats it in the answers to sign-in, sign-up, get-session and list-sessions, where a page script could read it). */
export async function withoutSessionTokens(response: Response): Promise<Response> {
  if (!response.headers.get("content-type")?.includes("application/json")) return response;
  const text = await response.text();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const body = text && JSON.stringify(JSON.parse(text, (key, value) => (key === "token" ? undefined : value)));
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}
