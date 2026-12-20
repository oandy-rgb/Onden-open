// The base map: one PMTiles file of the area the owner chose (Protomaps, OpenStreetMap data), made on the server by
// scripts/maps/build-basemap.sh and kept outside git. The app's map library reads it in parts (HTTP Range), so
// the whole file never travels: a view of a city fetches a few hundred kilobytes.
//
// Where it is: ONDEN_MAP_TILES, else content/maps/basemap.pmtiles beside the media (the content volume, so it outlives
// an image rebuild). No file — the browser app, the desktop app, a server nobody put one on — is not an error: the
// places answer says `basemap: false` and the page draws the pins on a plain background.
//
// Served like media to a signed-in person (routes/media.ts): Range, If-Range and an ETag. It is the same file for
// everyone and holds no one's notes, so a browser may keep it a day (`private`: no shared cache holds it).

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { config } from "../../config.js";
import { STORE } from "../../git.js";
import { parseMediaRange } from "../../services/mediaRange.js";

const basemapPath = () => config.str("ONDEN_MAP_TILES")?.trim() || join(STORE, "maps", "basemap.pmtiles");

async function basemapFile(): Promise<{ path: string; size: number; modifiedMs: number } | null> {
  const path = basemapPath();
  try {
    const st = await stat(path);
    return st.isFile() && st.size > 0 ? { path, size: st.size, modifiedMs: st.mtimeMs } : null;
  } catch {
    return null;
  }
}

/** Whether this server has a base map to give. */
export async function basemapAvailable(): Promise<boolean> {
  return (await basemapFile()) !== null;
}

/** The base map, whole or the part `Range` asks for. The caller has checked that someone is signed in. */
export async function serveBasemap(req: Request): Promise<Response> {
  const file = await basemapFile();
  if (!file) return Response.json({ error: "not found" }, { status: 404 });
  const etag = `"${file.size.toString(36)}-${Math.floor(file.modifiedMs).toString(36)}"`;
  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
    "Cache-Control": "private, max-age=86400",
    ETag: etag,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  };
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  const ifRange = req.headers.get("if-range");
  const range = ifRange !== null && ifRange !== etag ? { kind: "full" as const } : parseMediaRange(req.headers.get("range") ?? undefined, file.size);
  if (range.kind === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${file.size}` } });
  const start = range.kind === "partial" ? range.start : 0;
  const end = range.kind === "partial" ? range.end : file.size - 1;
  headers["Content-Length"] = String(end - start + 1);
  if (range.kind === "partial") headers["Content-Range"] = `bytes ${start}-${end}/${file.size}`;
  const status = range.kind === "partial" ? 206 : 200;
  if (req.method === "HEAD") return new Response(null, { status, headers });
  return new Response(Readable.toWeb(createReadStream(file.path, { start, end })) as ReadableStream<Uint8Array>, { status, headers });
}
