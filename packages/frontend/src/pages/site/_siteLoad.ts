// Load the published snapshot for a /site page and shape it into page data.
// The last shaped copy is kept with the server's ETag and checked with
// If-None-Match, so a page of an unchanged site neither downloads nor parses
// the whole site again. The cache holds only the served site, which is public
// already; the server answers 304 only for the content it serves now, so a
// takedown reaches the very next page.
import { readSiteData, type SiteData, type SiteSnapshot } from "../../components/siteFrame";

const API_BASE = process.env.SSR_API_URL ?? import.meta.env.PUBLIC_API_BASE_URL ?? "http://localhost:8787";

export type SiteLoad =
  | { kind: "ok"; data: SiteData }
  | { kind: "error" };

export function createSiteLoader(fetchImpl: typeof fetch, apiBase: string): (edition?: string) => Promise<SiteLoad> {
  let kept: { url: string; etag: string; data: SiteData } | null = null;
  return async (edition) => {
    try {
      const url = `${apiBase}/api/site${edition ? `?edition=${encodeURIComponent(edition)}` : ""}`;
      // A concurrent page may replace the slot before this request returns.
      // A 304 confirms only the copy whose validator this request supplied.
      const candidate = kept?.url === url ? kept : null;
      const res = await fetchImpl(url, candidate ? { headers: { "If-None-Match": candidate.etag } } : undefined);
      if (res.status === 304 && candidate) return { kind: "ok", data: candidate.data };
      if (res.ok) {
        const data = readSiteData((await res.json()) as SiteSnapshot);
        const etag = res.headers.get("ETag");
        kept = etag ? { url, etag, data } : null;
        return { kind: "ok", data };
      }
    } catch {
      // An unreachable or malformed API reads as "unavailable".
    }
    // Never answer from the kept copy when the server did not confirm it.
    kept = null;
    return { kind: "error" };
  };
}

export const loadSite = createSiteLoader((input, init) => fetch(input, init), API_BASE);
// Separate from the live site. A single slot bounds retained history, and each
// read still asks the server to confirm the edition after any takedown.
export const loadEdition: (id: string) => Promise<SiteLoad> = createSiteLoader((input, init) => fetch(input, init), API_BASE);
