// The map page (issue #2511; the owner's mock-up of 2026-12-08): every place the reader can read, wherever its note
// is. On a wide screen the list is on the left and the map on the right, and they follow each other: pointing at a
// row lights its pin, a row's click brings its pin into view and opens its card. A pin opens a small card (day, title,
// first words, 「打開」); only 「打開」 opens the note. Crowded pins merge into a numbered circle that zooms in when
// pressed; opening the page shows every place. Filters: 全部／這個月／今年, and a space. On a phone the map fills
// the screen and the list is a sheet that pulls up; the card sits at the bottom, and Back closes it first (useDismiss).
// The list ends with how many notes in the filter have no place, and how many with a place the server left out (it
// lists the newest few thousand); with none at all, the page says how to add one. Where the server has no base map
// (the browser app, a server nobody put a file on) there is no map to draw: the page is the list and its card, and
// says why the map is missing.
import { withPhoneHead } from "../../components/phone";
import { useEffect, useMemo, useState } from "react";
import { MapPin } from "lucide-react";
import { useDismiss } from "../../hooks/useEscapeKey";
import { useToday } from "../../hooks/useToday";
import { reads } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { hostKind } from "../../lib/hostCapabilities";
import { displayTitle } from "../../lib/noteLabel";
import { spaceLabel, useSpaces } from "../../lib/spaces";
import { classNames } from "../../lib/utils";
import { Button, FilterChips, LoadError, Pressable, Select } from "../../components/ui";
import EmptyState from "../../components/EmptyState";
import type { ModuleScreenProps } from "../types";
import MapCanvas from "./MapCanvas";
import type { MapPlacesResponse } from "@onden/contract";
import { filterPlaces, missingCount, type MapFilter, type MapRange } from "./mapModel";
import "./MapScreen.css";

type Data = MapPlacesResponse;

/** MM/DD of a YYYY-MM-DD day. */
const shortDay = (day: string) => `${day.slice(5, 7)}/${day.slice(8, 10)}`;

function MapPage({ online, onOpenNode }: ModuleScreenProps) {
  const t = useT();
  const today = useToday();
  const { spaces } = useSpaces(online);
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<MapFilter>({ range: "all", spaceId: null });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hotId, setHotId] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    reads.modules.map.places<Data>().then((d) => { if (live) setData(d); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [attempt]);

  const shown = useMemo(() => (data ? filterPlaces(data.places, filter, today) : []), [data, filter, today]);
  const missing = data ? missingCount(data.missing, filter, today) : 0;
  const selected = shown.find((p) => p.id === selectedId) ?? null;
  const pins = useMemo(() => shown.map((p) => ({ id: p.id, lat: p.lat, lng: p.lng, label: `${displayTitle(p.title)} · ${p.name}` })), [shown]);
  // The spaces the places are in: the filter offers only those.
  const placeSpaces = useMemo(() => {
    const ids = new Set((data?.places ?? []).map((p) => p.spaceId));
    return spaces.filter((s) => ids.has(s.id));
  }, [data, spaces]);

  // A new filter closes the card: its note may no longer be in the list.
  const changeFilter = (next: (f: MapFilter) => MapFilter) => { setSelectedId(null); setFilter(next); };
  // Back (and Esc) closes the card first, then the pulled-up list. Armed by the card that is on screen (`selected`),
  // not by an id that a filter may have left behind, so Back never closes nothing.
  useDismiss(() => { if (selected) { setSelectedId(null); return true; } if (sheetOpen) { setSheetOpen(false); return true; } return false; }, !!selected || sheetOpen);

  if (failed) return <section className="map-screen map-screen--empty"><LoadError online={online} onRetry={() => { setFailed(false); setAttempt((n) => n + 1); }} failed={t("The places could not be loaded.")} /></section>;
  if (!data) return <section className="map-screen" aria-busy="true"><p className="map-screen-quiet">{t("Loading…")}</p></section>;

  if (data.places.length === 0) {
    return (
      <section className="map-screen map-screen--empty">
        <EmptyState icon={<MapPin size={24} strokeWidth={1.5} aria-hidden="true" />} title={t("No places yet")}
          description={t("Open a note, press “+ Place” under its title and paste a Google Maps link. The note then shows up here.")} />
      </section>
    );
  }

  const ranges: Array<{ value: MapRange; label: string }> = [
    { value: "all", label: t("All") }, { value: "month", label: t("This month") }, { value: "year", label: t("This year") },
  ];
  const pick = (id: string) => { setSelectedId(id); setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 })); setSheetOpen(false); };
  const drawMap = data.basemap;
  const basemapNote = hostKind() === "server" ? t("The server has no base map yet.") : t("The map needs a connection to the server.");

  const card = selected && (
    <div className="map-card ui-surface--float" role="group" aria-label={displayTitle(selected.title)} data-testid="map-card">
      <span className="map-card-day">{selected.day.replaceAll("-", "/")}</span>
      <strong className="map-card-title">{displayTitle(selected.title)}</strong>
      <span className="map-card-place"><MapPin size={12} aria-hidden="true" /> {selected.name}</span>
      {selected.excerpt && <span className="map-card-excerpt">{selected.excerpt}</span>}
      <div className="map-card-actions">
        <Button size="sm" variant="ghost" onClick={() => setSelectedId(null)}>{t("Close")}</Button>
        <Button size="sm" variant="primary" onClick={() => onOpenNode(selected.id)}>{t("Open it")}</Button>
      </div>
    </div>
  );

  return (
    <section className={classNames("map-screen", !drawMap && "map-screen--list-only")} aria-label={t("Map")}>
      <div className="map-screen-body">
      <aside className={classNames("map-list", sheetOpen && "is-open")} aria-label={t("Notes with a place")}>
        <div className="map-list-head">
          {drawMap && <Pressable type="button" className="map-list-grab" aria-expanded={sheetOpen} aria-label={sheetOpen ? t("Fold the list") : t("Pull up the list")} onClick={() => setSheetOpen((o) => !o)} />}
          <span className="map-list-count">{t("{n} with a place", { n: shown.length })}</span>
          <FilterChips label={t("Time range")} value={filter.range} options={ranges} onChange={(range) => changeFilter((f) => ({ ...f, range: range as MapRange }))} />
          {placeSpaces.length > 1 && (
            <Select aria-label={t("Which space")} value={filter.spaceId ?? ""} onChange={(e) => changeFilter((f) => ({ ...f, spaceId: e.target.value || null }))}>
              <option value="">{t("Every space")}</option>
              {placeSpaces.map((s) => <option key={s.id} value={s.id}>{spaceLabel(s)}</option>)}
            </Select>
          )}
        </div>
        {!drawMap && <p className="map-list-note" role="status">{basemapNote}</p>}
        {!drawMap && card && <div className="map-list-card">{card}</div>}
        <ul className="map-list-items">
          {shown.map((p) => (
            <li key={p.id}>
              <Pressable type="button" className={classNames("map-list-item", p.id === hotId && "is-lit")} aria-current={p.id === selectedId ? "true" : undefined} data-map-row={p.id}
                onClick={() => pick(p.id)} onPointerEnter={() => setHotId(p.id)} onPointerLeave={() => setHotId(null)}>
                <span className="map-list-day">{shortDay(p.day)}</span>
                <span className="map-list-title">{displayTitle(p.title)}</span>
                <span className="map-list-excerpt">{p.name}{p.excerpt ? ` · ${p.excerpt}` : ""}</span>
              </Pressable>
            </li>
          ))}
        </ul>
        {missing > 0 && <p className="map-list-missing">{t("{n} more without a place", { n: missing })}</p>}
        {data.placesCutOff > 0 && <p className="map-list-missing" data-testid="map-cut-off">{t("{n} more with a place are not listed: only the newest are shown.", { n: data.placesCutOff })}</p>}
      </aside>
      {drawMap && (
        <div className="map-area">
          <MapCanvas places={pins} selectedId={selectedId} hotId={hotId} onSelect={setSelectedId} onHover={setHotId} focus={focus} card={card} />
        </div>
      )}
      </div>
    </section>
  );
}

export default withPhoneHead("Map", MapPage);
