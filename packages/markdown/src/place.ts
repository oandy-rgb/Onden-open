// A note's place (the reserved attribute `PLACE_ATTR`, sharedContract.ts): what its value may hold, and the one way a
// place gets in — a Google Maps link the person pastes. The app and the server read the value with the same rule, so
// a value one side accepts the other never refuses.
//
// The value is JSON: {"name":"台北101","lat":25.033964,"lng":121.564468,"url":"https://maps.app.goo.gl/…"}.
// `url` is the link it was made from (optional); the coordinates are rounded to 6 decimals (about 10 cm).

import { PLACE_ATTR } from "./sharedContract.js";

export { PLACE_ATTR };

export type Place = { name: string; lat: number; lng: number; url?: string };

/** Longest name kept (a place name, not a paragraph). */
export const PLACE_NAME_MAX = 200;
/** Longest source link kept. */
export const PLACE_URL_MAX = 2048;

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const isLat = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= -90 && n <= 90;
const isLng = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= -180 && n <= 180;
const isHttpsUrl = (url: string) => { try { return new URL(url).protocol === "https:"; } catch { return false; } };

/** The place a stored value holds, or null when it is not one (anything else is refused on write). */
export function decodePlace(value: string | null | undefined): Place | null {
  if (typeof value !== "string" || value === "" || value.length > PLACE_NAME_MAX * 4 + PLACE_URL_MAX + 200) return null;
  let raw: unknown;
  try { raw = JSON.parse(value); } catch { return null; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { name, lat, lng, url, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  if (typeof name !== "string" || name.trim() === "" || name.length > PLACE_NAME_MAX || name !== name.trim()) return null;
  if (!isLat(lat) || !isLng(lng)) return null;
  if (url !== undefined && (typeof url !== "string" || url.length > PLACE_URL_MAX || !isHttpsUrl(url))) return null;
  return { name, lat, lng, ...(url === undefined ? {} : { url }) };
}

/** Whether `value` is a place this version stores. */
export const isPlaceValue = (value: string): boolean => decodePlace(value) !== null;

/** The stored value of a place: the name trimmed, the coordinates rounded. Throws on a place `decodePlace` would refuse,
 *  so a caller cannot store a value the server then rejects. */
export function encodePlace(place: Place): string {
  const value = JSON.stringify({
    name: place.name.trim(), lat: round6(place.lat), lng: round6(place.lng),
    ...(place.url ? { url: place.url } : {}),
  });
  if (!decodePlace(value)) throw new RangeError("not a place");
  return value;
}

/** Where 「在地圖開啟」 goes: Google Maps' own search link for the coordinates (the documented Maps URLs form). */
export function placeMapsUrl(place: Pick<Place, "lat" | "lng">): string {
  return `https://www.google.com/maps/search/?api=1&query=${round6(place.lat)},${round6(place.lng)}`;
}

// ---- Reading a pasted Google Maps link -------------------------------------------------------------------------

/** What a pasted link gave: the coordinates, the name the link carries (or the text pasted before it, as Google Maps'
 *  share sheet sends 「台北101 https://maps.app.goo.gl/…」), and the link itself. */
export type PlaceLink = { lat: number; lng: number; name: string | null; url: string };

/** Why a paste gave no place:
 *  - `no_link`: there is no web address in it.
 *  - `not_google_maps`: an address, but not Google Maps'.
 *  - `short_link`: a share link (maps.app.goo.gl, goo.gl/maps) — its place is only known after asking Google where it
 *    leads, which the server does (`url` is the link to resolve).
 *  - `no_coordinates`: a Google Maps link that does not say where (a search by name only, a route).
 *  - `too_long`: longer than a link is kept. */
export type PlaceLinkProblem = "no_link" | "not_google_maps" | "short_link" | "no_coordinates" | "too_long";
export type PlaceLinkResult = { ok: true; link: PlaceLink } | { ok: false; reason: PlaceLinkProblem; url?: string };

const URL_IN_TEXT = /https?:\/\/[^\s<>"'「」『』（）]+/i;
// A coordinate pair as Google writes it in `q=`, `query=`, `ll=`, a path segment: "25.03,121.56", "25.03, 121.56", "loc:25.03+121.56".
const PAIR = /^(?:loc:)?\s*(-?\d{1,3}(?:\.\d+)?)\s*(?:,|\+|%2C|\s)\s*\+?(-?\d{1,3}(?:\.\d+)?)\s*$/i;
// `@25.0339639,121.5644722,17z` in the path: where the map was looking.
const AT_PAIR = /@(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)(?:,|$|\/|\?)/;
// `!3d25.0339639!4d121.5644722` in a /place/ link's data: the place's own pin, which beats where the map was looking.
const DATA_PAIR = /!3d(-?\d{1,3}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/g;
const COORD_PARAMS = ["q", "query", "ll", "center", "destination", "daddr", "sll"];

/** The link found in pasted text, without trailing punctuation, and over https: an http:// Google Maps link (old
 *  bookmarks, shared text) names the same place, and a stored place keeps only https links (`decodePlace`). */
function linkIn(text: string): { url: string; index: number } | null {
  const found = URL_IN_TEXT.exec(text);
  if (!found) return null;
  return { url: found[0].replace(/[.,;:!?。，、）)\]]+$/, "").replace(/^http:\/\//i, "https://"), index: found.index };
}

const isGoogleHost = (host: string) => /(^|\.)google\.(com|[a-z]{2,3}|com?\.[a-z]{2})$/i.test(host);

/** A Google Maps share link that names no place until it is followed (maps.app.goo.gl/…, goo.gl/maps/…). */
export function isPlaceShortLink(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  const host = u.hostname.toLowerCase();
  return host === "maps.app.goo.gl" || (host === "goo.gl" && u.pathname.startsWith("/maps"));
}

/** Whether a link is Google Maps' at all (a full link or a share link). */
export function isGoogleMapsLink(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (isPlaceShortLink(url)) return true;
  const host = u.hostname.toLowerCase();
  if (host.startsWith("maps.") && isGoogleHost(host.slice(5))) return true;
  return isGoogleHost(host) && (u.pathname === "/maps" || u.pathname.startsWith("/maps/"));
}

const pairOf = (lat: string, lng: string): { lat: number; lng: number } | null => {
  const a = Number(lat), b = Number(lng);
  return isLat(a) && isLng(b) ? { lat: round6(a), lng: round6(b) } : null;
};

function decodeSegment(segment: string): string {
  const plus = segment.replace(/\+/g, " ");
  try { return decodeURIComponent(plus); } catch { return plus; }
}

/** A name, unless the text is only coordinates (or empty). */
function nameOfText(text: string): string | null {
  const name = text.trim();
  // A name longer than a place name is kept is no name (the person types one).
  if (name === "" || name.length > PLACE_NAME_MAX || PAIR.test(name) || name.startsWith("@") || name.startsWith("data=")) return null;
  return name;
}

/** The name a path segment after /place/ or /search/ carries. */
const nameOfSegment = (segment: string | undefined): string | null => segment ? nameOfText(decodeSegment(segment)) : null;

/** The place a full Google Maps link points at. `null` coordinates when the link does not say where. */
function readFullLink(u: URL): { coords: { lat: number; lng: number } | null; name: string | null } {
  const path = u.pathname;
  const segments = path.split("/").filter(Boolean);
  const kindAt = segments.findIndex((s) => s === "place" || s === "search");
  const pathName = kindAt >= 0 ? nameOfSegment(segments[kindAt + 1]) : null;
  const whole = path + u.search + u.hash;

  let coords: { lat: number; lng: number } | null = null;
  // 1. The pin of a /place/ link (the last one: a link that moved on from a first place names the newest last).
  for (const m of whole.matchAll(DATA_PAIR)) coords = pairOf(m[1]!, m[2]!) ?? coords;
  // 2. Coordinates given as the query (?q=25.03,121.56, ?api=1&query=…, ?ll=…).
  let queryName: string | null = null;
  if (!coords) {
    for (const key of COORD_PARAMS) {
      const v = u.searchParams.get(key);
      if (v === null) continue;
      const m = PAIR.exec(v.trim());
      if (m) { coords = pairOf(m[1]!, m[2]!); if (coords) break; }
      else if (key === "q" || key === "query") queryName ??= nameOfText(v);
    }
  } else {
    const q = u.searchParams.get("q") ?? u.searchParams.get("query");
    if (q !== null && !PAIR.test(q.trim())) queryName = nameOfText(q);
  }
  // 3. A path segment that is itself the coordinates (/maps/place/25.03,121.56/, /maps/search/25.03,+121.56).
  if (!coords && kindAt >= 0) {
    const m = PAIR.exec(decodeSegment(segments[kindAt + 1] ?? ""));
    if (m) coords = pairOf(m[1]!, m[2]!);
  }
  // 4. Where the map was looking (/@25.03,121.56,17z): the only position a plain map link has.
  if (!coords) {
    const m = AT_PAIR.exec(path);
    if (m) coords = pairOf(m[1]!, m[2]!);
  }
  return { coords, name: pathName ?? queryName };
}

/** The text before the link, when it reads as a name (Google Maps' share sheet: 「台北101\nhttps://…」). */
function nameBefore(text: string, linkAt: number): string | null {
  const before = text.slice(0, linkAt).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const last = before[before.length - 1];
  if (!last || last.length > PLACE_NAME_MAX) return null;
  return last;
}

/** Read a pasted Google Maps link (or the share text it came in). Pure: a share link is reported as `short_link` for the
 *  caller to resolve on the server (`readResolvedPlaceLink`). */
export function readPlaceLink(text: string): PlaceLinkResult {
  const found = linkIn(text);
  if (!found) return { ok: false, reason: "no_link" };
  const { url } = found;
  if (url.length > PLACE_URL_MAX) return { ok: false, reason: "too_long" };
  if (!isGoogleMapsLink(url)) return { ok: false, reason: "not_google_maps" };
  if (isPlaceShortLink(url)) return { ok: false, reason: "short_link", url };
  const { coords, name } = readFullLink(new URL(url));
  if (!coords) return { ok: false, reason: "no_coordinates" };
  return { ok: true, link: { ...coords, name: name ?? nameBefore(text, found.index), url } };
}

/** A share link's place, once the server knows where it leads (`target`, the address Google redirected to). The place
 *  keeps the share link the person pasted as its `url`, and the name pasted before it when the target names none. */
export function readResolvedPlaceLink(pasted: string, target: string): PlaceLinkResult {
  const found = linkIn(pasted);
  const shortUrl = found?.url ?? null;
  if (!shortUrl || !isPlaceShortLink(shortUrl)) return { ok: false, reason: "no_link" };
  if (!isGoogleMapsLink(target) || isPlaceShortLink(target)) return { ok: false, reason: "no_coordinates" };
  const { coords, name } = readFullLink(new URL(target));
  if (!coords) return { ok: false, reason: "no_coordinates" };
  return { ok: true, link: { ...coords, name: name ?? nameBefore(pasted, found!.index), url: shortUrl } };
}

// ---- The Markdown export ---------------------------------------------------------------------------------------

/** The frontmatter key a place travels as in the Markdown export: `location: [lat, lng]`, the form Obsidian's map
 *  plugins read. The name is the note's to say in its text; only the coordinates go. */
export const PLACE_EXPORT_KEY = "location";

/** The coordinates a `location` field of an imported file holds, or null when it is not a pair of coordinates (「台北」,
 *  three numbers), which stays the author's own field. A file cannot say who wrote a pair, and a doubtful one is private:
 *  any two numbers that name a point are read as a place, in Onden's order or, when only that one fits (GeoJSON's
 *  `[lng, lat]`), the other. A list of two, or one text 「lat, lng」 with or without brackets. */
export function readImportedPlace(value: string | string[] | undefined): Pick<Place, "lat" | "lng"> | null {
  const text = Array.isArray(value)
    ? (value.length === 2 ? value.join(",") : value.length === 1 ? value[0]! : "")
    : (value ?? "");
  // Runs of spaces first become one: PAIR backtracks over them, and a file's field has no length limit.
  const m = PAIR.exec(text.replace(/\s+/g, " ").trim().replace(/^\[(.*)\]$/, "$1").trim());
  return m ? pairOf(m[1]!, m[2]!) ?? pairOf(m[2]!, m[1]!) : null;
}

/** The export's line for a place (a flow list of two numbers, not the quoted strings entryFor would write). */
export const placeExportEntry = (place: Pick<Place, "lat" | "lng">): { key: string; lines: string[] } =>
  ({ key: PLACE_EXPORT_KEY, lines: [`${PLACE_EXPORT_KEY}: [${round6(place.lat)}, ${round6(place.lng)}]`] });
