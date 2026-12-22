// The sign-in client. The session and signing out are lib/sessionStore (plain
// fetch, at boot); signing in and up load better-auth's client when first used
// (lib/authActions), so callers see one client and need not know which is which.
import { useSyncExternalStore } from "react";
import type { actionsClient } from "./authActions";
import { authBaseUrl } from "./authUrl";
import { getSession, refetchSession, sessionSnapshot, signOut, subscribeSession } from "./sessionStore";

type Actions = typeof actionsClient;

/** A sign-in or sign-up through better-auth; a success is read back into the session. */
async function signingIn<T extends { error: unknown }>(run: (client: Actions) => Promise<T>): Promise<T> {
  const { actionsClient: client } = await import("./authActions");
  const result = await run(client);
  if (!result.error) void refetchSession();
  return result;
}

export const authClient = {
  useSession: () => useSyncExternalStore(subscribeSession, sessionSnapshot, sessionSnapshot),
  getSession: () => getSession(),
  signOut,
  signIn: {
    email: (...args: Parameters<Actions["signIn"]["email"]>) => signingIn((c) => c.signIn.email(...args)),
    social: (...args: Parameters<Actions["signIn"]["social"]>) => signingIn((c) => c.signIn.social(...args)),
  },
  signUp: {
    email: (...args: Parameters<Actions["signUp"]["email"]>) => signingIn((c) => c.signUp.email(...args)),
  },
};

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
