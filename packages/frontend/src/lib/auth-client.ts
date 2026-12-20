import { createAuthClient } from "better-auth/react";
import { getApiBase } from "./api";
import { pageOrigin } from "./pageUrl";

// better-auth client appends `/api/auth/*` to baseURL itself, so the
// baseURL must be the SITE ORIGIN, NOT the api prefix. Passing "/api"
// here yields URLs like `/api/sign-in/email` (missing the auth segment)
// → 401. The library also requires an absolute URL during hydration
// (URL constructor throws on relative paths), so resolve at runtime
// against the page origin (pageOrigin in api.ts).
//
// If getApiBase() returns an absolute URL that already contains /api
// (e.g. a pre-shim localStorage value pointing at backend:8787/api),
// strip the trailing /api before passing it through. Otherwise default
// to the current page's origin — same-origin via nginx is the intended
// setup.
function authBaseUrl(): string {
  if (typeof window === "undefined") return "";
  const raw = getApiBase();
  if (!raw) return pageOrigin();
  let abs = raw;
  if (!/^https?:\/\//i.test(raw)) {
    abs = new URL(raw, pageOrigin()).toString();
  }
  return abs.replace(/\/+$/, "").replace(/\/api$/, "");
}

/** The sign-in check (GET get-session, LoginGate) gives up after this long, like the boot's other reads
 *  (lib/api readWithDeadline). On a Wi-Fi with no way out a request is neither answered nor failed until the
 *  connection times out (minutes on a tablet, #2361), and the page waited on 「Loading…」 for all of it; a check that
 *  fails is "cannot reach the server", and LoginGate opens the account this device last verified, offline. Only that
 *  read: signing in, out or up keeps waiting for its answer. */
const SESSION_CHECK_DEADLINE_MS = 15_000;

/** better-fetch request hook: a deadline on the session check (see SESSION_CHECK_DEADLINE_MS); other requests as they are. */
function boundSessionCheck<T extends { url: string | URL; method?: string; signal?: AbortSignal | null }>(request: T): T {
  if ((request.method ?? "GET").toUpperCase() !== "GET" || !new URL(String(request.url), "http://x").pathname.endsWith("/get-session")) return request;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Session check timed out", "TimeoutError")), SESSION_CHECK_DEADLINE_MS);
  const caller = request.signal;
  caller?.addEventListener("abort", () => { clearTimeout(timer); controller.abort(caller.reason); }, { once: true });
  request.signal = controller.signal;
  return request;
}

export const authClient = createAuthClient({
  baseURL: authBaseUrl(),
  fetchOptions: { onRequest: boundSessionCheck },
});

export const { signIn, signOut, signUp, useSession } = authClient;

// ── OAuth social providers ────────────────────────────────────────────────
// The set the UI knows how to render a branded button for. A provider id the
// backend reports but we don't recognize here is ignored (forward-compat: the
// server may enable one before the UI ships a button for it).
export const KNOWN_SOCIAL_PROVIDERS = ["github", "google"] as const;
export type SocialProvider = (typeof KNOWN_SOCIAL_PROVIDERS)[number];

/**
 * Parse the `GET /api/auth/providers` payload into the ordered list of
 * provider ids the UI should show. Pure + defensive so it's unit-testable
 * without a network: tolerates a missing/garbage body (→ []), dedupes, drops
 * unknown ids, and preserves KNOWN_SOCIAL_PROVIDERS order for stable layout.
 */
export function parseConfiguredProviders(payload: unknown): SocialProvider[] {
  const raw =
    payload && typeof payload === "object" && Array.isArray((payload as { providers?: unknown }).providers)
      ? (payload as { providers: unknown[] }).providers
      : [];
  const set = new Set(raw.filter((id): id is string => typeof id === "string"));
  return KNOWN_SOCIAL_PROVIDERS.filter((id) => set.has(id));
}

/** Fetch which OAuth providers the deployment has configured. Never throws. */
export async function fetchConfiguredProviders(): Promise<SocialProvider[]> {
  try {
    const base = authBaseUrl();
    const res = await fetch(`${base}/api/auth/providers`, { credentials: "include" });
    if (!res.ok) return [];
    return parseConfiguredProviders(await res.json());
  } catch {
    return [];
  }
}
