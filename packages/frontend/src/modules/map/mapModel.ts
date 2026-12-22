// The map page's rules as pure functions (issue #2511): which places a filter shows, how many notes in it have none,
// which pins merge into a numbered circle at the current zoom, and where the camera goes to show a set of places.
// Nothing here knows MapLibre: the screen projects the points and hands them in, so each rule is tested on its own.

import type { MapPlace, MissingPlaceBucket } from "@onden/contract";

export type MapRange = "all" | "month" | "year";
export type MapFilter = { range: MapRange; spaceId: string | null };

/** Whether a day (YYYY-MM-DD) or a month (YYYY-MM) is inside the range, given today (YYYY-MM-DD). */
function inRange(dayOrMonth: string, range: MapRange, today: string): boolean {
  if (range === "all") return true;
  // The year (YYYY) or the month (YYYY-MM) both start with.
  const prefix = range === "month" ? /^\d{4}-\d{2}/.exec(today)?.[0] : /^\d{4}/.exec(today)?.[0];
  return !!prefix && dayOrMonth.startsWith(prefix);
}

/** The places the filter shows: in the range (by the note's day) and the space (null: every space). Newest first. */
export function filterPlaces(places: readonly MapPlace[], filter: MapFilter, today: string): MapPlace[] {
  return places
    .filter((p) => inRange(p.day, filter.range, today) && (filter.spaceId === null || p.spaceId === filter.spaceId))
    .sort((a, b) => (a.day === b.day ? a.title.localeCompare(b.title) : a.day < b.day ? 1 : -1));
}

/** How many notes the filter covers that have no place (「還有 N 則沒有地點」). */
export function missingCount(buckets: readonly MissingPlaceBucket[], filter: MapFilter, today: string): number {
  let n = 0;
  for (const b of buckets) {
    if (inRange(b.month, filter.range, today) && (filter.spaceId === null || b.spaceId === filter.spaceId)) n += b.count;
  }
  return n;
}

/** A point on screen (pixels), for one place. */
type ScreenPoint = { id: string; x: number; y: number };
/** One pin on screen: a place alone, or a numbered circle of places close together. */
export type PinGroup = { x: number; y: number; ids: string[] };

/** Pins closer than `radius` pixels merge into one group, placed at their average. Greedy in the given order, so the
 *  same input always gives the same groups; `radius` 0 merges only pins on the very same pixel. */
export function clusterPins(points: readonly ScreenPoint[], radius: number): PinGroup[] {
  const groups: PinGroup[] = [];
  for (const p of points) {
    const near = groups.find((g) => Math.hypot(g.x - p.x, g.y - p.y) <= radius);
    if (near) {
      const n = near.ids.length;
      near.x = (near.x * n + p.x) / (n + 1);
      near.y = (near.y * n + p.y) / (n + 1);
      near.ids.push(p.id);
    } else {
      groups.push({ x: p.x, y: p.y, ids: [p.id] });
    }
  }
  return groups;
}

/** Where the camera goes to show every one of `points` inside a `width` × `height` view with `padding` pixels to spare:
 *  the centre, and the zoom (Web Mercator, 512-pixel tiles, as MapLibre counts it). One place, or places on the same
 *  spot, get `maxZoom`. Null for no places. */
export function cameraFor(
  points: ReadonlyArray<{ lat: number; lng: number }>,
  view: { width: number; height: number; padding: number },
  limits: { minZoom: number; maxZoom: number } = { minZoom: 3, maxZoom: 16 },
): { center: { lat: number; lng: number }; zoom: number } | null {
  if (points.length === 0) return null;
  const xs = points.map((p) => mercatorX(p.lng));
  const ys = points.map((p) => mercatorY(p.lat));
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const center = { lng: unmercatorX((x0 + x1) / 2), lat: unmercatorY((y0 + y1) / 2) };
  const w = Math.max(1, view.width - view.padding * 2);
  const h = Math.max(1, view.height - view.padding * 2);
  const span = Math.max((x1 - x0) * 512 / w, (y1 - y0) * 512 / h);
  const zoom = span === 0 ? limits.maxZoom : Math.log2(1 / span);
  return { center, zoom: Math.min(limits.maxZoom, Math.max(limits.minZoom, zoom)) };
}

type MapView = { lng: number; lat: number; zoom: number };
/** A box in degrees, as a PMTiles header gives the area its file covers. */
export type MapBox = { west: number; south: number; east: number; north: number };

/** The view this device last had, read back from storage: null for anything that is not a usable view (nothing stored,
 *  a value another version wrote, a number out of range), so the next rule decides instead. */
export function parseSavedView(raw: unknown): MapView | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { lng, lat, zoom } = raw as Record<string, unknown>;
  if (typeof lng !== "number" || typeof lat !== "number" || typeof zoom !== "number") return null;
  if (![lng, lat, zoom].every(Number.isFinite)) return null;
  if (lng < -180 || lng > 180 || lat < -85 || lat > 85 || zoom < 0 || zoom > 24) return null;
  return { lng, lat, zoom };
}

/** Where a newly opened map looks, with no place named in the code:
 *  1. where this device last looked (`saved`);
 *  2. else every place at once (`cameraFor`);
 *  3. else the area the base map file covers (`basemapBox`, from the file's own header);
 *  4. else nowhere: null (no map is drawn then). */
export function openingView(
  input: { saved: MapView | null; places: ReadonlyArray<{ lat: number; lng: number }>; basemapBox: MapBox | null },
  size: { width: number; height: number; padding: number },
  limits?: { minZoom: number; maxZoom: number },
): MapView | null {
  if (input.saved) return input.saved;
  const box = input.basemapBox;
  const corners = box && Object.values(box).every(Number.isFinite) ? [{ lat: box.south, lng: box.west }, { lat: box.north, lng: box.east }] : [];
  const fit = cameraFor(input.places.length > 0 ? input.places : corners, size, limits);
  return fit && { lng: fit.center.lng, lat: fit.center.lat, zoom: fit.zoom };
}

// Web Mercator in world units (0..1): x grows east, y grows south.
const mercatorX = (lng: number) => (lng + 180) / 360;
const mercatorY = (lat: number) => {
  const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
const unmercatorX = (x: number) => x * 360 - 180;
const unmercatorY = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
