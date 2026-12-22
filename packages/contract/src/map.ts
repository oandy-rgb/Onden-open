// The map page's one read (GET /api/map/places; backend modules/map/places.ts, frontend modules/map). Pure types.

/** A note with a place, as the map page lists it. `day` is YYYY-MM-DD: a day note's own date, else the day the note
 *  was made in the workspace's zone. */
export type MapPlace = {
  id: string;
  title: string;
  /** The place's name (the note's `_place`). */
  name: string;
  lat: number;
  lng: number;
  day: string;
  /** The first words of the note, plain text. */
  excerpt: string;
  spaceId: string | null;
};

/** Notes without a place, counted by space and month (YYYY-MM): enough for 「還有 N 則沒有地點」 under any filter. */
export type MissingPlaceBucket = { spaceId: string | null; month: string; count: number };

export type MapPlacesResponse = {
  places: MapPlace[];
  /** How many more notes with a place the server left out (it lists the newest few thousand): the page says so under the list. */
  placesCutOff: number;
  missing: MissingPlaceBucket[];
  /** Whether this server has a base map file to give (GET /api/map/basemap.pmtiles). */
  basemap: boolean;
};
