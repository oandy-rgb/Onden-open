// A web page's own metadata (title, description, og:image), read from one
// SSRF-hardened fetch. Used by the bookmark route (routes/bookmark.ts) to fill
// a bookmark note and to tell quick capture a shared link's title.
//
// HTML parsing is by hand (htmlMeta.ts and one regex) — Cheerio / linkedom would
// be cleaner but pull extra dependencies for a route that only needs `<title>`
// and a few meta tags.

import { decodeHtmlEntities, cutToUnits } from "@onden/markdown";
import { metaTags } from "./htmlMeta.js";
import { safeFetch } from "./safeFetch.js";

/** The first non-empty `content` of a <meta> whose property or name is `key`. */
function metaContent(tags: readonly Map<string, string>[], key: string): string | null {
  const tag = tags.find((t) => t.get("content") && (t.get("property")?.toLowerCase() === key || t.get("name")?.toLowerCase() === key));
  return tag ? tag.get("content")!.trim() : null;
}

function extractTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  return m ? m[1].trim() : null;
}

/** What a fetched page says about itself: its og:title or <title>, else the
 *  fallback; its description and og:image when it has them. Pure (tested in
 *  test/pageMeta.test.ts). */
export function pageMetaFromHtml(html: string, fallbackTitle: string): { title: string; description: string; imageUrl: string | null } {
  const tags = metaTags(html);
  const og = metaContent(tags, "og:title");
  const raw = extractTitle(html);
  const title = decodeHtmlEntities(cutToUnits(og ?? raw ?? fallbackTitle, 200));
  const ogDesc = metaContent(tags, "og:description");
  const metaDesc = metaContent(tags, "description");
  const description = decodeHtmlEntities(cutToUnits(ogDesc ?? metaDesc ?? "", 500));
  return { title, description, imageUrl: metaContent(tags, "og:image") };
}

/** Fetch a page once and read its metadata; null when it cannot be read. */
export async function fetchPageMeta(url: string, fallbackTitle: string) {
  try {
    // SSRF-hardened (audit #2): user-supplied url, server-side fetch.
    const res = await safeFetch(url, {
      headers: { "User-Agent": "Onden/1.0 (bookmark fetcher)" },
      timeoutMs: 8_000,
      maxBytes: 2 * 1024 * 1024,
    });
    if (res.status >= 200 && res.status < 300) return pageMetaFromHtml(res.text, fallbackTitle);
  } catch {
    // Best effort — the caller falls back to the URL's host name.
  }
  return null;
}
