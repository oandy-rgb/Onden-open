// How big one JSON file inside a backup may be, for the side that writes it (backupArchive.ts) and the side that reads it
// (backupFile.ts), so that a backup this server makes is one it takes. A file that would be over is written as several.

const MB = 1024 * 1024;
/** One sidecar (a note's JSON, the manifest, spaces.json, extras.json) at most; a note's Markdown file and README.txt too.
 *  A memory bound: the text is held whole while it is parsed. */
export const MAX_JSON_BYTES = 64 * MB;
/** What parsing one JSON sidecar may take in memory, estimated before it is parsed (jsonParseCost). The parsed form of many
 *  tiny values takes many times the text's size, so MAX_JSON_BYTES alone does not bound a parse: `[{},{},…]` of that length
 *  takes about 1.4 GB and ends the process. A count of values alone cannot tell that from real content: stickers carry
 *  strokes, which are arrays of points. Measured on V8: MAX_JSON_BYTES of points like `[123.4,456.7,0.52]` takes about
 *  330 MB and the same length of numbers alone about 320 MB, both within this; even points of the shortest form, `[1,2]`,
 *  pass up to about 28 MB of text. A flood of empty objects stops at about 17 MB of text (≈ 360 MB parsed). Two checks run
 *  at once at most (MAX_VERIFIES). */
const MAX_JSON_PARSE_BYTES = 400 * MB;
/** The estimate's prices (bytes each, measured on V8): an object or array, and any other value (counted by its comma). */
const PARSED_CONTAINER_BYTES = 64;
const PARSED_VALUE_BYTES = 10;

/** The further files of stickers beside extras.json, which holds the first of them: `.onden/stickers-<n>.json`,
 *  `{"stickers":[…]}`. A backup whose stickers fit in extras.json has none. */
export const stickersPath = (n: number): string => `.onden/stickers-${n}.json`;
export const STICKERS_RE = /^\.onden\/stickers-([1-9]\d{0,5})\.json$/;

/** What parsing `text` would take, estimated without parsing it: each `{` and `[` outside a string costs
 *  PARSED_CONTAINER_BYTES, each `,` (one more member) PARSED_VALUE_BYTES. Counting stops once it passes the bound. */
function parseCost(text: string): number {
  const mark = /["{[,]/g;
  let cost = 0;
  for (let found = mark.exec(text); found; found = mark.exec(text)) {
    if (found[0] !== '"') {
      if ((cost += found[0] === "," ? PARSED_VALUE_BYTES : PARSED_CONTAINER_BYTES) > MAX_JSON_PARSE_BYTES) return cost;
      continue;
    }
    // Past the string: its closing quote is the first one with an even number of backslashes before it.
    let at = found.index, escapes = 1;
    while (escapes % 2 === 1) {
      at = text.indexOf('"', at + 1);
      if (at < 0) return cost;
      for (escapes = 0; text[at - 1 - escapes] === "\\";) escapes++;
    }
    mark.lastIndex = at + 1;
  }
  return cost;
}

/** Whether parsing `text` would take more than a sidecar may. */
export const parsesTooLarge = (text: string): boolean => parseCost(text) > MAX_JSON_PARSE_BYTES;

/** `items` cut, in order, into runs that each fit one sidecar file. The first run shares its file with `besides` (the text
 *  already in it) and may be empty; every other run has at least one item. */
export function sidecarRuns<T>(items: readonly T[], besides: string): T[][] {
  const runs: T[][] = [[]];
  let bytes = Buffer.byteLength(besides);
  let cost = parseCost(besides);
  for (const item of items) {
    const text = JSON.stringify(item);
    // one more of each for its comma
    const size = Buffer.byteLength(text) + 1;
    const price = parseCost(text) + PARSED_VALUE_BYTES;
    if ((bytes + size > MAX_JSON_BYTES || cost + price > MAX_JSON_PARSE_BYTES) && (runs.length === 1 || runs.at(-1)!.length > 0)) {
      runs.push([]);
      // the braces and key of a file of its own
      bytes = 64;
      cost = 2 * PARSED_CONTAINER_BYTES;
    }
    runs.at(-1)!.push(item);
    bytes += size;
    cost += price;
  }
  return runs;
}
