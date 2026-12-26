// The site server's one way to the API (server-side rendering only; the app in the browser goes through lib/data).
// It owns the address and that a redirect is never followed: what another host answers must not be served as the
// site's own, so a redirect rejects like an unreachable API.

const API_BASE = process.env.SSR_API_URL ?? import.meta.env.PUBLIC_API_BASE_URL ?? "http://localhost:8787";

export function createSiteApi(fetchImpl: typeof fetch, base: string): (path: string, init?: RequestInit) => Promise<Response> {
  return (path, init) => fetchImpl(`${base}${path}`, { ...init, redirect: "error" });
}

/** `fetch` is looked up at each call, so a test can stand in for it. */
export const siteApi = createSiteApi((input, init) => fetch(input, init), API_BASE);
