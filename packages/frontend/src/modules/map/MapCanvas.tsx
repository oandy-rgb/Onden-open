// A map with pins: MapLibre GL draws the base map (a PMTiles file the server gives in parts), the pins are buttons
// laid over it, merged into a numbered circle where they crowd (mapModel clusterPins). Written to be used again (the
// folder overview's small map, later): it knows places, not notes — what a pin opens is the caller's.
//
//   <MapCanvas places={shown} selectedId={id} hotId={hover} onSelect={setId} onHover={setHover}
//     focus={focus} card={<PlaceCard …/>} />
//
// It is drawn only where the server has a base map file (the caller checks); nothing here names a region.
// - Where it opens: mapModel.openingView — where this device last looked (PREFS.mapView, kept when the person moves the
//   map), else every place, else the area the base map file says it covers (its own header). The camera fits every place
//   again when the set changes (`places` by identity of their ids) unless the person has moved the map since; when
//   `focus.n` changes it moves to `focus.id` if that pin is off screen. A numbered circle zooms to show its places.
// - Two fingers zoom and pan in MapLibre itself; the container says `touch-action: none` (the page's own zoom is off
//   for the whole app, and the root's touch-action is not touched).
// - WebGL can be taken away (a tablet that switched apps, a restarted graphics process). MapLibre draws again when the
//   context comes back; when it does not come back in time, the map is made again from scratch.
// - Theme changes re-read the colour tokens and restyle the map.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { observeRootAttributes } from "../../lib/documentAccess";
import { observeSize } from "../../lib/observeSize";
import { useT } from "../../lib/i18n";
import { classNames } from "../../lib/utils";
import { getPrefJson, PREFS, setPrefJson } from "../../lib/prefs";
import { Button, Pressable } from "../../components/ui";
import { cameraFor, clusterPins, openingView, parseSavedView, type MapBox, type PinGroup } from "./mapModel";
import { MAP_COLOR_TOKENS, mapStyle, type MapColors } from "./mapStyle";
import { BasemapSource } from "./basemapSource";
import mapWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

export type MapPin = { id: string; lat: number; lng: number; label: string };

type Props = {
  places: readonly MapPin[];
  selectedId: string | null;
  hotId: string | null;
  onSelect: (id: string | null) => void;
  onHover?: (id: string | null) => void;
  /** Bring `id` into view when `n` changes (a click in the list). */
  focus?: { id: string; n: number } | null;
  /** Drawn by the selected pin (a phone puts it at the bottom: CSS). */
  card?: ReactNode;
  className?: string;
};

/** Pins closer than this (CSS pixels) become one numbered circle. */
const CLUSTER_RADIUS = 34;
/** How long a lost WebGL context may stay away before the map is made again. */
const RESTORE_WAIT_MS = 2500;
const PADDING = 56;

/** The base map file, one per page: the PMTiles reader (its header says what area the file covers) and the protocol
 *  that answers MapLibre's tile requests from it. */
let archive: import("pmtiles").PMTiles | null = null;

/** The colours, from the tokens as this element sees them, normalised to rgba() (MapLibre does not read color-mix). */
function readColors(el: HTMLElement): MapColors {
  const probe = el.ownerDocument.createElement("span");
  el.appendChild(probe);
  const canvas = el.ownerDocument.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const out = {} as MapColors;
  for (const [key, token] of Object.entries(MAP_COLOR_TOKENS) as Array<[keyof MapColors, string]>) {
    probe.style.color = `var(${token})`;
    const computed = getComputedStyle(probe).color;
    if (!ctx) { out[key] = computed; continue; }
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = computed;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    out[key] = `rgba(${r}, ${g}, ${b}, ${(a ?? 255) / 255})`;
  }
  probe.remove();
  return out;
}

/** The area the base map file covers, from its header; null when the header cannot be read (the places decide). */
async function basemapBox(file: import("pmtiles").PMTiles): Promise<MapBox | null> {
  try {
    const h = await file.getHeader();
    const box = { west: h.minLon, south: h.minLat, east: h.maxLon, north: h.maxLat };
    return Object.values(box).every(Number.isFinite) ? box : null;
  } catch {
    return null;
  }
}

export default function MapCanvas({ places, selectedId, hotId, onSelect, onHover, focus, card, className }: Props) {
  const t = useT();
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [ready, setReady] = useState(0);
  const [groups, setGroups] = useState<PinGroup[]>([]);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [rebuild, setRebuild] = useState(0);
  // Whether the person has moved the map since the places last changed: until then a new size refits them.
  const moved = useRef(false);
  const placesRef = useRef(places);
  placesRef.current = places;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  // The map opened where this device last looked: the first fit of the places must not take that away.
  const holdOpening = useRef(false);
  const byId = useMemo(() => new Map(places.map((p) => [p.id, p])), [places]);
  const idsKey = useMemo(() => places.map((p) => p.id).join(","), [places]);

  // Make the map (again, after a lost context that did not come back).
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    let restoreTimer: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    void (async () => {
      const [maplibregl, { Protocol, PMTiles }] = await Promise.all([import("maplibre-gl"), import("pmtiles")]);
      if (disposed) return;
      if (!archive) {
        // Bundle the module worker and its shared imports alongside the hashed production chunks.
        maplibregl.setWorkerUrl(mapWorkerUrl);
        const protocol = new Protocol();
        archive = new PMTiles(new BasemapSource());
        protocol.add(archive);
        maplibregl.addProtocol("pmtiles", protocol.tile);
      }
      const saved = parseSavedView(getPrefJson(PREFS.mapView));
      const box = saved || placesRef.current.length > 0 ? null : await basemapBox(archive);
      if (disposed) return;
      const opening = openingView({ saved, places: placesRef.current, basemapBox: box }, { width: el.clientWidth, height: el.clientHeight, padding: PADDING });
      if (saved) { holdOpening.current = true; moved.current = true; }
      let map: MapLibreMap;
      try {
        map = new maplibregl.Map({
          container: el, style: mapStyle(readColors(el)), center: opening ? [opening.lng, opening.lat] : [0, 0], zoom: opening?.zoom ?? 0,
          attributionControl: { compact: false }, localIdeographFontFamily: "sans-serif", dragRotate: false, pitchWithRotate: false,
          maxZoom: 18, minZoom: 3,
        });
      } catch {
        setFailed(true); // no WebGL at all: the list still works
        return;
      }
      map.touchZoomRotate.disableRotation();
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
      mapRef.current = map;
      const project = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const points = placesRef.current.map((p) => { const s = map.project([p.lng, p.lat]); return { id: p.id, x: s.x, y: s.y }; });
          setGroups(clusterPins(points, CLUSTER_RADIUS));
          const selected = placesRef.current.find((p) => p.id === selectedRef.current);
          setAnchor(selected ? map.project([selected.lng, selected.lat]) : null);
        });
      };
      const byHand = (e: { originalEvent?: unknown }) => { if (e.originalEvent) moved.current = true; };
      map.on("dragstart", byHand);
      map.on("zoomstart", byHand);
      // Only a view the person chose is kept (not the automatic fit): the next opening starts there. Memory of this
      // device only; storage that cannot be written is left as it is (lib/prefs never throws).
      map.on("moveend", () => {
        if (!moved.current) return;
        const c = map.getCenter();
        setPrefJson(PREFS.mapView, { lng: c.lng, lat: c.lat, zoom: map.getZoom() });
      });
      // A click on the map itself (not the end of a drag, and not on a pin: those are buttons over it) closes the card.
      map.on("click", () => onSelectRef.current(null));
      map.on("move", project);
      map.on("resize", project);
      map.on("load", () => { if (!disposed) setReady((n) => n + 1); });
      map.on("webglcontextlost", () => {
        clearTimeout(restoreTimer);
        restoreTimer = setTimeout(() => { if (!disposed) setRebuild((n) => n + 1); }, RESTORE_WAIT_MS);
      });
      map.on("webglcontextrestored", () => { clearTimeout(restoreTimer); map.triggerRepaint(); });
      project();
    })();
    return () => {
      disposed = true;
      clearTimeout(restoreTimer);
      cancelAnimationFrame(frame);
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // `rebuild` makes a new map; places, selection and colours update the one there.
  }, [rebuild]);

  // Theme: the colours come from the tokens.
  useEffect(() => observeRootAttributes(["data-theme", "class", "style"], () => {
    const map = mapRef.current;
    if (map && host.current) map.setStyle(mapStyle(readColors(host.current)));
  }), []);

  // Size: the map fills its box.
  useEffect(() => {
    const el = host.current;
    // The page settles its size after the map is made (a phone's sheet, a container query): fit again until moved by hand.
    return el ? observeSize(el, () => { mapRef.current?.resize(); if (!moved.current) fitAll(false); }) : undefined;
  }, []);

  /** Show every place (opening the page, a new filter, 「顯示全部」). */
  function fitAll(animate: boolean) {
    const map = mapRef.current;
    const el = host.current;
    if (!map || !el) return;
    const camera = cameraFor(placesRef.current, { width: el.clientWidth, height: el.clientHeight, padding: PADDING });
    if (camera) map[animate ? "easeTo" : "jumpTo"]({ center: [camera.center.lng, camera.center.lat], zoom: camera.zoom });
    map.fire("move");
  }
  // A new set of places: show them all.
  useEffect(() => {
    if (holdOpening.current && ready > 0) { holdOpening.current = false; return; }
    moved.current = false;
    fitAll(false);
  }, [idsKey, ready]);

  // The selection moved: the card follows its pin.
  useEffect(() => { mapRef.current?.fire("move"); }, [selectedId]);

  // A click in the list: bring that pin into view if it is not.
  useEffect(() => {
    const map = mapRef.current;
    const place = focus ? byId.get(focus.id) : undefined;
    if (!map || !place || !host.current) return;
    const at = map.project([place.lng, place.lat]);
    const { clientWidth: w, clientHeight: h } = host.current;
    if (at.x < PADDING || at.y < PADDING || at.x > w - PADDING || at.y > h - PADDING) map.easeTo({ center: [place.lng, place.lat] });
  }, [focus, byId]);

  function openGroup(group: PinGroup) {
    if (group.ids.length === 1) { onSelect(group.ids[0]!); return; }
    const map = mapRef.current;
    const el = host.current;
    if (!map || !el) return;
    const camera = cameraFor(group.ids.map((id) => byId.get(id)!).filter(Boolean), { width: el.clientWidth, height: el.clientHeight, padding: PADDING }, { minZoom: 3, maxZoom: 18 });
    if (!camera) return;
    // Places on the very same spot never part: go one step past where they stop moving apart.
    const zoom = Math.max(camera.zoom, map.getZoom() + 1);
    map.easeTo({ center: [camera.center.lng, camera.center.lat], zoom: Math.min(18, zoom) });
  }

  return (
    <div className={classNames("map-canvas", className)}>
      <div ref={host} className="map-canvas-gl" />
      {places.length > 1 && <Button size="sm" className="map-canvas-fit" onClick={() => fitAll(true)}>{t("Show all")}</Button>}
      {failed && <p className="map-canvas-note" role="status">{t("This device cannot draw the map. The list still works.")}</p>}
      <div className="map-canvas-pins">
        {groups.map((group) => {
          const many = group.ids.length > 1;
          const lit = group.ids.includes(hotId ?? "") || group.ids.includes(selectedId ?? "");
          const label = many ? t("{n} places here: zoom in", { n: group.ids.length }) : byId.get(group.ids[0]!)?.label ?? "";
          return (
            <Pressable key={group.ids.join(",")} type="button" data-map-pin={many ? undefined : group.ids[0]} data-map-cluster={many ? group.ids.length : undefined}
              className={classNames("map-pin", many && "map-pin--many", lit && "is-lit")}
              style={{ "--pin-x": `${group.x}px`, "--pin-y": `${group.y}px` } as React.CSSProperties} aria-label={label} title={label}
              onClick={() => openGroup(group)}
              onPointerEnter={() => onHover?.(many ? null : group.ids[0]!)} onPointerLeave={() => onHover?.(null)}>
              {many ? group.ids.length : null}
            </Pressable>
          );
        })}
      </div>
      {card && anchor && <div className="map-canvas-card" style={{ "--card-x": `${anchor.x}px`, "--card-y": `${anchor.y}px` } as React.CSSProperties}>{card}</div>}
    </div>
  );
}
