// The base map file, read in parts through the app's own request path (lib/data: the signed-in account, the
// protocol header), not the PMTiles library's plain fetch — the server gives it only to someone signed in, and the
// installed apps talk to another origin. One `Source` per map; `getKey` names the file for the library's cache.
import type { RangeResponse, Source } from "pmtiles";
import { reads } from "../../lib/data";
import { BASEMAP_KEY } from "./mapStyle";

export class BasemapSource implements Source {
  getKey(): string {
    return BASEMAP_KEY;
  }

  async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    const part = await reads.modules.map.basemapPart(offset, length, signal, etag);
    return { data: part.data, etag: part.etag, cacheControl: part.cacheControl, expires: part.expires };
  }
}
