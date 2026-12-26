// The owner's one-time invite link (audit D110): `/?join#invite=<token>`. A link
// made before the token moved behind "#" is `/?invite=<token>`, still read.
//
// The token is read ONCE at boot (before the URL canonicaliser rewrites the
// search string), kept in sessionStorage for this tab (and in memory), and:
//   * sent with an email sign-up as the X-Onden-Invite header, so a closed
//     server (ONDEN_SIGNUP first-only) lets the invited person register;
//   * mirrored in the onden_invite cookie (an hour, the whole site), which a
//     first OAuth sign-in's callback carries to the server (same-site
//     deployments only). The pending token is read from the cookie too, for
//     a sign-in that finishes on a page without this tab's sessionStorage: so
//     any tab of this browser opened within that hour sees the invite and
//     claims it first, which keeps a second tab from joining as a plain member;
//   * spent by POST /api/invites/claim right after sign-in, BEFORE the
//     workspace mounts (InviteClaimGate) — so no other request can make the
//     login an ordinary viewer first.
// The server decides everything; the token here proves nothing by itself.
import { pageOrigin, readUrlParams, stripUrlParams, takeFragmentParam } from "./pageUrl";
import { getApiBase } from "./api";
import { SESSION_KEYS, readSession, removeSession, writeSession } from "./sessionPrefs";

const COOKIE = "onden_invite";
// Kept in memory too, for a tab whose sessionStorage is unavailable.
let memo: string | null = null;

function setCookie(value: string | null): void {
  if (typeof document === "undefined") return;
  // Secure wherever the page is https: the cookie is then never sent over plain http. Not on an http server, where
  // the browser would refuse to store it.
  const flags = `path=/; SameSite=Lax${pageOrigin().startsWith("https:") ? "; Secure" : ""}`;
  try {
    document.cookie = value
      ? `${COOKIE}=${encodeURIComponent(value)}; max-age=3600; ${flags}`
      : `${COOKIE}=; max-age=0; ${flags}`;
  } catch { /* cookies blocked: the header path still works for email sign-up */ }
}

function cookieToken(): string | null {
  if (typeof document === "undefined") return null;
  try {
    const match = /(?:^|;\s*)onden_invite=([^;]+)/.exec(document.cookie);
    return match ? decodeURIComponent(match[1]!) : null;
  } catch { return null; }
}

/** Read the invite from the address bar once, keep it for this tab, and strip
 *  it from the URL (a reload or a shared screenshot does not carry it on).
 *  Returns the token now pending, from the URL or an earlier capture. */
export function captureInviteFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  const fragment = takeFragmentParam("invite");
  const fromUrl = (fragment ?? readUrlParams().get("invite"))?.trim();
  if (fromUrl) {
    writeSession(SESSION_KEYS.inviteToken, fromUrl); // not kept when storage is blocked: `memo` covers it
    setCookie(fromUrl);
    stripUrlParams(["invite", "join"]);
    memo = fromUrl;
  }
  return pendingInviteToken();
}

/** The invite token this tab still has to claim, if any. */
export function pendingInviteToken(): string | null {
  return readSession(SESSION_KEYS.inviteToken) ?? memo ?? cookieToken();
}

/** The claim finished (or the person chose to continue without it). */
export function forgetInviteToken(): void {
  memo = null;
  removeSession(SESSION_KEYS.inviteToken);
  setCookie(null);
}

/** Headers for an auth request made while an invite is pending. */
export function inviteRequestHeaders(): Record<string, string> {
  const token = pendingInviteToken();
  return token ? { "X-Onden-Invite": token } : {};
}

/** The full link the owner copies: the app's own address + the server's
 *  invite path (`/?join#invite=…`). With a configured server address (native app)
 *  that server's origin, which also serves the web app. */
export function inviteLinkFor(invitePath: string): string {
  const base = getApiBase();
  let origin = pageOrigin();
  if (base && /^https?:\/\//i.test(base)) {
    try { origin = new URL(base).origin; } catch { /* keep the page origin */ }
  }
  return origin + invitePath;
}
