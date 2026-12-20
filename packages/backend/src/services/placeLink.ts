// A pasted Google Maps share link (maps.app.goo.gl/…, goo.gl/maps/…) names no place until it is followed, and the app
// cannot follow it (the browser's cross-origin rule hides the redirect). The server asks Google where it leads — one
// hop at a time, never leaving Google's map addresses — and reads the place with the same pure rule the app uses
// (@onden/markdown place.ts). Nothing is stored here; the place is written by the ordinary attribute write.

import { isGoogleMapsLink, isPlaceShortLink, readPlaceLink, readResolvedPlaceLink, type PlaceLinkResult } from "@onden/markdown/place";
import { safeFetch } from "./safeFetch.js";

/** Hops a share link may take before it names a place (goo.gl → maps.app.goo.gl → google.com/maps). */
const MAX_HOPS = 3;

/** Why a share link gave no place beyond what `readPlaceLink` reports: Google could not be reached, or did not answer
 *  with a map address. */
type ResolvedPlaceLink = PlaceLinkResult | { ok: false; reason: "unreachable" };

/** Where `shortUrl` leads: the first address that is a full Google Maps link, or null. `fetchLocation` is the one
 *  network step (a test passes its own). */
async function followShareLink(
  shortUrl: string,
  fetchLocation: (url: string) => Promise<string | null> = googleLocation,
): Promise<string | null> {
  let url = shortUrl;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const next = await fetchLocation(url);
    if (!next) return null;
    const target = new URL(next, url).toString();
    // Only Google's map addresses are followed: a share link that leads anywhere else is not read.
    if (!isGoogleMapsLink(target)) return null;
    if (!isPlaceShortLink(target)) return target;
    url = target;
  }
  return null;
}

async function googleLocation(url: string): Promise<string | null> {
  const res = await safeFetch(url, { redirect: "manual", timeoutMs: 5_000, maxBytes: 256 * 1024, headers: { "user-agent": "Mozilla/5.0 (compatible; Onden)" } });
  const location = res.headers.location;
  return typeof location === "string" ? location : null;
}

/** The place a pasted text names: a full link is read as it is; a share link is followed first. */
export async function resolvePlaceLink(
  text: string,
  fetchLocation?: (url: string) => Promise<string | null>,
): Promise<ResolvedPlaceLink> {
  const read = readPlaceLink(text);
  if (read.ok || read.reason !== "short_link" || !read.url) return read;
  let target: string | null;
  try {
    target = await followShareLink(read.url, fetchLocation);
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  return target ? readResolvedPlaceLink(text, target) : { ok: false, reason: "no_coordinates" };
}
