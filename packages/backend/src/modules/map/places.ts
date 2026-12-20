// The map page's data: the notes the reader may read that have a place, and the count of those that have none, by
// space and month. Both reads are services/nodeSearch.ts (notesWithPlace, notesWithoutPlaceByMonth), with the read
// policy pushed into the query: nothing is read whole and filtered after. Here they are shaped for the page.

import { noteSummary } from "@onden/markdown";
import { decodePlace } from "@onden/markdown/place";
import type { MapPlace, MapPlacesResponse } from "@onden/contract";
import { notesWithPlace, notesWithoutPlaceByMonth } from "../../services/nodeSearch.js";
import type { ActorCtx } from "../../types.js";
import { basemapAvailable } from "./basemap.js";

/** At most this many places are drawn (the newest first): a map with more pins than this is no longer readable. */
const MAP_PLACES_MAX = 2000;
const PLACE_EXCERPT_MAX = 80;

export async function mapPlaces(actor: ActorCtx, workspaceId: string, max = MAP_PLACES_MAX): Promise<MapPlacesResponse> {
  const placed = await notesWithPlace(actor, workspaceId, max);
  const missing = await notesWithoutPlaceByMonth(actor, workspaceId);
  const places: MapPlace[] = [];
  for (const row of placed) {
    // A value this version does not read is no pin (the write rule refuses it; an older or newer one may differ).
    const place = decodePlace(row.place);
    if (!place) continue;
    places.push({
      id: row.id, title: row.title, name: place.name, lat: place.lat, lng: place.lng, day: row.day,
      excerpt: noteSummary(row.markdown ?? "", { title: row.title, maxLen: PLACE_EXCERPT_MAX }), spaceId: row.space_id,
    });
  }
  return {
    places,
    // Rows the limit left out (the count is before the limit); a stored value this version cannot read is no pin and no cut.
    placesCutOff: Math.max(0, Number(placed[0]?.total ?? 0) - placed.length),
    missing: missing.map((r) => ({ spaceId: r.space_id, month: r.month, count: Number(r.count) })),
    basemap: await basemapAvailable(),
  };
}
