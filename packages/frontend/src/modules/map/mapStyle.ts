// The base map's look, built in code from the app's colour tokens (so dark mode follows the theme) over the layers
// of a Protomaps basemap file (v4 layer names: earth, water, landuse, roads, boundaries, places). Names read in
// Traditional Chinese first (`name:zh-Hant`), else the local name. No `glyphs` URL: MapLibre then draws every label
// with the device's own fonts (Chinese with `localIdeographFontFamily`, Latin and digits with `text-font`), so no font
// file is downloaded or kept in the repo.  The map is drawn only where the server has a base map file.
import type { StyleSpecification } from "maplibre-gl";

/** The colours the map is drawn with, as rgba() text MapLibre reads. */
export type MapColors = { land: string; water: string; park: string; road: string; majorRoad: string; line: string; label: string; halo: string };

/** The app's tokens each colour comes from (read on the map's own element, so a theme change re-reads them). */
export const MAP_COLOR_TOKENS: Record<keyof MapColors, string> = {
  land: "--ac-bg", water: "--ac-info-soft", park: "--ac-success-soft", road: "--ac-surface",
  majorRoad: "--ac-warning-soft", line: "--ac-line", label: "--ac-muted", halo: "--ac-bg",
};

/** The source name the pmtiles:// protocol answers for. */
export const BASEMAP_KEY = "onden-basemap";
const BASEMAP_SOURCE_URL = `pmtiles://${BASEMAP_KEY}`;

const NAME = ["coalesce", ["get", "name:zh-Hant"], ["get", "name"]] as unknown as string;

export function mapStyle(colors: MapColors): StyleSpecification {
  const background = { id: "background", type: "background" as const, paint: { "background-color": colors.land } };
  return {
    version: 8,
    sources: {
      basemap: {
        type: "vector", url: BASEMAP_SOURCE_URL,
        attribution: "© OpenStreetMap 貢獻者",
      },
    },
    layers: [
      background,
      { id: "water", type: "fill", source: "basemap", "source-layer": "water", paint: { "fill-color": colors.water } },
      { id: "parks", type: "fill", source: "basemap", "source-layer": "landuse",
        filter: ["in", ["get", "kind"], ["literal", ["park", "forest", "nature_reserve", "national_park", "wood", "grass", "garden", "cemetery"]]],
        paint: { "fill-color": colors.park } },
      { id: "roads-minor", type: "line", source: "basemap", "source-layer": "roads",
        filter: ["in", ["get", "kind"], ["literal", ["minor_road", "other"]]], minzoom: 12,
        paint: { "line-color": colors.road, "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.5, 16, 4] } },
      { id: "roads-major", type: "line", source: "basemap", "source-layer": "roads",
        filter: ["in", ["get", "kind"], ["literal", ["highway", "major_road"]]],
        paint: { "line-color": colors.majorRoad, "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.5, 16, 7] } },
      { id: "boundaries", type: "line", source: "basemap", "source-layer": "boundaries",
        paint: { "line-color": colors.line, "line-width": 1, "line-dasharray": [2, 2] } },
      { id: "places", type: "symbol", source: "basemap", "source-layer": "places",
        layout: { "text-field": NAME, "text-font": ["sans-serif"], "text-size": ["interpolate", ["linear"], ["zoom"], 6, 11, 14, 14], "text-max-width": 8 },
        paint: { "text-color": colors.label, "text-halo-color": colors.halo, "text-halo-width": 1.5 } },
    ],
  };
}
