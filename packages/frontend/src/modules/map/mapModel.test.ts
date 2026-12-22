// The map page's rules (modules/map/mapModel.ts): filters, the 「還有 N 則沒有地點」 count, merging pins, and the camera
// that shows a set of places. Each has a negative control: what must not merge, not count, not be shown.
import { describe, expect, it } from "vitest";
import type { MapPlace } from "@onden/contract";
import { cameraFor, clusterPins, filterPlaces, missingCount, openingView, parseSavedView } from "./mapModel";

const place = (id: string, day: string, spaceId: string | null = "s1", lat = 25.03, lng = 121.56): MapPlace =>
  ({ id, title: id, name: id, lat, lng, day, excerpt: "", spaceId });
const TODAY = "2026-12-08";
const PLACES = [place("a", "2026-12-05"), place("b", "2026-11-20", "s2"), place("c", "2025-12-30"), place("d", "2026-12-01", "s2")];

describe("filterPlaces", () => {
  it("全部 shows every place, newest first", () => {
    expect(filterPlaces(PLACES, { range: "all", spaceId: null }, TODAY).map((p) => p.id)).toEqual(["a", "d", "b", "c"]);
  });
  it("這個月 and 今年 cut by the note's day; last December is not this month", () => {
    expect(filterPlaces(PLACES, { range: "month", spaceId: null }, TODAY).map((p) => p.id)).toEqual(["a", "d"]);
    expect(filterPlaces(PLACES, { range: "year", spaceId: null }, TODAY).map((p) => p.id)).toEqual(["a", "d", "b"]);
  });
  it("a space shows only its own places; a place with no space is not in any space", () => {
    expect(filterPlaces([...PLACES, place("e", "2026-12-02", null)], { range: "all", spaceId: "s2" }, TODAY).map((p) => p.id)).toEqual(["d", "b"]);
  });
});

describe("missingCount", () => {
  const buckets = [{ spaceId: "s1", month: "2026-12", count: 3 }, { spaceId: "s2", month: "2026-12", count: 2 }, { spaceId: "s1", month: "2026-01", count: 4 }, { spaceId: "s1", month: "2025-12", count: 7 }];
  it("counts the notes without a place the filter covers", () => {
    expect(missingCount(buckets, { range: "all", spaceId: null }, TODAY)).toBe(16);
    expect(missingCount(buckets, { range: "month", spaceId: null }, TODAY)).toBe(5);
    expect(missingCount(buckets, { range: "year", spaceId: "s1" }, TODAY)).toBe(7);
  });
  it("control: another year's same month and another space are not counted", () => {
    expect(missingCount(buckets, { range: "month", spaceId: "s1" }, TODAY)).toBe(3);
    expect(missingCount([], { range: "all", spaceId: null }, TODAY)).toBe(0);
  });
});

describe("clusterPins", () => {
  it("pins within the radius merge into one circle at their middle", () => {
    const groups = clusterPins([{ id: "a", x: 100, y: 100 }, { id: "b", x: 110, y: 100 }, { id: "c", x: 300, y: 300 }], 34);
    expect(groups).toEqual([{ x: 105, y: 100, ids: ["a", "b"] }, { x: 300, y: 300, ids: ["c"] }]);
  });
  it("control: pins farther apart than the radius stay apart; radius 0 merges only the same pixel", () => {
    expect(clusterPins([{ id: "a", x: 0, y: 0 }, { id: "b", x: 35, y: 0 }], 34)).toHaveLength(2);
    expect(clusterPins([{ id: "a", x: 5, y: 5 }, { id: "b", x: 5, y: 5 }, { id: "c", x: 6, y: 5 }], 0).map((g) => g.ids)).toEqual([["a", "b"], ["c"]]);
    expect(clusterPins([], 34)).toEqual([]);
  });
  it("the same input gives the same groups", () => {
    const pts = Array.from({ length: 50 }, (_, i) => ({ id: String(i), x: (i * 37) % 200, y: (i * 53) % 200 }));
    expect(clusterPins(pts, 34)).toEqual(clusterPins(pts, 34));
  });
});

describe("cameraFor", () => {
  const view = { width: 800, height: 600, padding: 56 };
  it("frames every place: Taiwan north to south needs a wide view, two streets a close one", () => {
    const island = cameraFor([{ lat: 25.3, lng: 121.5 }, { lat: 21.9, lng: 120.8 }], view)!;
    const streets = cameraFor([{ lat: 25.033, lng: 121.564 }, { lat: 25.035, lng: 121.566 }], view)!;
    expect(island.zoom).toBeGreaterThan(5);
    expect(island.zoom).toBeLessThan(8);
    expect(streets.zoom).toBeGreaterThan(14);
    expect(island.center.lat).toBeCloseTo(23.6, 0);
    expect(island.center.lng).toBeCloseTo(121.15, 1);
  });
  it("the framed places fit inside the padding (Web Mercator, 512-pixel tiles)", () => {
    const pts = [{ lat: 25.1697, lng: 121.4396 }, { lat: 25.1097, lng: 121.8445 }];
    const cam = cameraFor(pts, view)!;
    const scale = 512 * 2 ** cam.zoom;
    const x = (lng: number) => ((lng + 180) / 360) * scale;
    expect(Math.abs(x(pts[1]!.lng) - x(pts[0]!.lng))).toBeLessThanOrEqual(view.width - 2 * view.padding + 1e-6);
  });
  it("one place gets the closest zoom allowed; none gives no camera (control)", () => {
    const one = cameraFor([{ lat: 25, lng: 121 }], view)!;
    expect(one.zoom).toBe(16);
    expect(one.center.lat).toBeCloseTo(25, 9);
    expect(one.center.lng).toBeCloseTo(121, 9);
    expect(cameraFor([], view)).toBeNull();
  });
});

describe("parseSavedView", () => {
  it("takes a view this device wrote", () => {
    expect(parseSavedView({ lng: 10.5, lat: -20, zoom: 7.25 })).toEqual({ lng: 10.5, lat: -20, zoom: 7.25 });
  });
  it("refuses what is not a usable view, so the next rule decides (negative controls)", () => {
    for (const bad of [null, undefined, "x", 3, [], {}, { lng: 1, lat: 2 }, { lng: "1", lat: 2, zoom: 3 }, { lng: NaN, lat: 2, zoom: 3 },
      { lng: 181, lat: 0, zoom: 3 }, { lng: 0, lat: 86, zoom: 3 }, { lng: 0, lat: 0, zoom: -1 }, { lng: 0, lat: 0, zoom: 25 }, { lng: Infinity, lat: 0, zoom: 3 }]) {
      expect(parseSavedView(bad)).toBeNull();
    }
  });
});

describe("openingView: where a new map looks (no region is written in the code)", () => {
  const size = { width: 800, height: 600, padding: 56 };
  const box = { west: -10, south: 35, east: 5, north: 45 };
  const saved = { lng: 30, lat: 40, zoom: 9 };
  const places = [{ lat: -33.9, lng: 18.4 }, { lat: -33.8, lng: 18.5 }];

  it("where this device last looked comes first, over the places and over the file's area", () => {
    expect(openingView({ saved, places, basemapBox: box }, size)).toEqual(saved);
  });
  it("without a saved view it fits every place, wherever they are", () => {
    const v = openingView({ saved: null, places, basemapBox: box }, size)!;
    expect(v.lat).toBeCloseTo(-33.85, 1);
    expect(v.lng).toBeCloseTo(18.45, 1);
    expect(v.zoom).toBeGreaterThan(8);
    // Control: the file's area plays no part while a place is there.
    expect(Math.abs(v.lng - (box.west + box.east) / 2)).toBeGreaterThan(10);
  });
  it("with no place it takes the area the base map file covers", () => {
    const v = openingView({ saved: null, places: [], basemapBox: box }, size)!;
    expect(v.lng).toBeCloseTo(-2.5, 1);
    expect(v.lat).toBeGreaterThan(38);
    expect(v.lat).toBeLessThan(42);
    expect(v.zoom).toBeGreaterThan(3);
    expect(v.zoom).toBeLessThan(8);
  });
  it("with nothing to go by there is no view (and not a default region)", () => {
    expect(openingView({ saved: null, places: [], basemapBox: null }, size)).toBeNull();
    expect(openingView({ saved: null, places: [], basemapBox: { west: NaN, south: 0, east: 1, north: 1 } }, size)).toBeNull();
  });
});
