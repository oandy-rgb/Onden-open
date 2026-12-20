#!/usr/bin/env bash
# The map page's base map (issue #2511): the area YOU name, cut out of a Protomaps daily build of OpenStreetMap, made
# on the server and never committed. There is no default area: say where, or the script stops and tells you how.
#
#   scripts/maps/build-basemap.sh --bbox WEST,SOUTH,EAST,NORTH --maxzoom N [--dry-run] [output]
#
#   --bbox     the box in degrees of longitude and latitude, west,south,east,north (e.g. a city, a country, a continent).
#   --maxzoom  the deepest zoom kept. Each level down is about four times the size of the one above: 14 shows streets,
#              12 shows towns and main roads. The size depends on the area, so measure it first, with --dry-run.
#   --dry-run  prints how many tiles and bytes each zoom level would take and writes nothing. Run it for a few
#              --maxzoom values and pick the biggest that fits the disk and the download you accept.
#   output     default: packages/backend/content/maps/basemap.pmtiles (the content volume, so it outlives an image
#              rebuild). Set ONDEN_MAP_TILES to the file's path when it is somewhere else (modules/map/basemap.ts).
#
# Needs the `pmtiles` command (go-pmtiles, BSD-3-Clause: https://github.com/protomaps/go-pmtiles/releases). It reads
# only the parts of the planet file inside the box, over HTTP, so the planet is never downloaded whole.
# PROTOMAPS_BUILD picks the build (a date, YYYYMMDD, as listed at https://maps.protomaps.com/builds); by default the
# build of two days ago (UTC), which is out by then. If that one is missing, pick one from the list and set it.
# The map data is © OpenStreetMap contributors, under the ODbL: the map page shows 「© OpenStreetMap 貢獻者」 and
# THIRD_PARTY_NOTICES.md says the same.
set -euo pipefail
cd "$(dirname "$0")/../.."

usage() {
  cat >&2 <<'T'
No area given, so nothing was made: this script has no default area.

Say which area the map should cover and how deep it should go:
  scripts/maps/build-basemap.sh --bbox WEST,SOUTH,EAST,NORTH --maxzoom N [--dry-run] [output]

  --bbox     west,south,east,north in degrees (longitude first), the box around the places you note.
  --maxzoom  the deepest zoom level kept (about 12 to 15; each level is roughly four times the one above).
  --dry-run  see the size of every zoom level for that box first, and write nothing. Measure before you choose:
             the size depends on the area and on the level, so there is no number to copy.
T
  exit 2
}

bbox="" maxzoom="" dry="" out=""
while [ $# -gt 0 ]; do
  case "$1" in
    --bbox) bbox=${2:-}; shift 2 || usage ;;
    --bbox=*) bbox=${1#*=}; shift ;;
    --maxzoom) maxzoom=${2:-}; shift 2 || usage ;;
    --maxzoom=*) maxzoom=${1#*=}; shift ;;
    --dry-run) dry=1; shift ;;
    -h|--help) usage ;;
    -*) echo "unknown option: $1" >&2; usage ;;
    *) out=$1; shift ;;
  esac
done
[ -n "$bbox" ] && [ -n "$maxzoom" ] || usage
[[ "$bbox" =~ ^-?[0-9.]+,-?[0-9.]+,-?[0-9.]+,-?[0-9.]+$ ]] || { echo "--bbox must look like WEST,SOUTH,EAST,NORTH (four numbers, commas, no spaces)" >&2; usage; }
[[ "$maxzoom" =~ ^[0-9]+$ ]] && [ "$maxzoom" -le 15 ] || { echo "--maxzoom must be a whole number, 15 at most" >&2; usage; }

command -v pmtiles >/dev/null || { echo "pmtiles is not installed: https://github.com/protomaps/go-pmtiles/releases" >&2; exit 2; }
build=${PROTOMAPS_BUILD:-$(date -u -d '2 days ago' +%Y%m%d)}
src="https://build.protomaps.com/$build.pmtiles"
missing_build() { echo "extract failed: is build $build listed at https://maps.protomaps.com/builds? Set PROTOMAPS_BUILD=YYYYMMDD" >&2; }

if [ -n "$dry" ]; then
  pmtiles extract "$src" /dev/null --bbox="$bbox" --maxzoom="$maxzoom" --dry-run || { missing_build; exit 1; }
  echo "dry run: nothing was written. Try other --maxzoom values, then run again without --dry-run." >&2
  exit 0
fi

out=${out:-packages/backend/content/maps/basemap.pmtiles}
mkdir -p "$(dirname "$out")"
tmp="$out.part"
pmtiles extract "$src" "$tmp" --bbox="$bbox" --maxzoom="$maxzoom" || { missing_build; rm -f "$tmp"; exit 1; }
pmtiles verify "$tmp"
mv "$tmp" "$out"
echo "wrote $out ($(du -h "$out" | cut -f1)) from Protomaps build $build"
echo "The server finds it at that path; if you put it elsewhere, set ONDEN_MAP_TILES to the file's path."
