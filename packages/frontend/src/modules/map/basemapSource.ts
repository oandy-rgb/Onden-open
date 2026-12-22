// The base map file, read in parts through the app's own request path (lib/data: the signed-in account, the
// protocol header), not the PMTiles library's plain fetch — the server gives it only to someone signed in, and the
// installed apps talk to another origin. One `Source` per map; `getKey` names the file for the library's cache.
import { EtagMismatch, type RangeResponse, type Source } from "pmtiles";
import { reads } from "../../lib/data";
import { BASEMAP_KEY } from "./mapStyle";

export class BasemapSource implements Source {
  getKey(): string {
    return BASEMAP_KEY;
  }

  /** A refused or failed part throws: the map then draws that area blank and tries it again later. */
  async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    const res = await reads.modules.map.basemapPart(offset, length, signal, etag);
    if (!res.ok) throw new Error(`base map part: ${res.status}`);
    const sentEtag = res.headers.get("ETag") ?? undefined;
    const sentLength = Number(res.headers.get("Content-Length") ?? NaN);
    // A file swapped while the map was open: the body is not read, so a stale page never pulls the whole file as one
    // "part". The library answers this by reading the header of the new file again and retrying once.
    const wholeFileInstead = res.status === 200 && !(sentLength <= length);
    if ((etag && sentEtag && sentEtag !== etag) || wholeFileInstead) {
      await res.body?.cancel().catch(() => undefined);
      throw new EtagMismatch("The base map file was replaced while the map was open.");
    }
    return {
      data: await res.arrayBuffer(),
      etag: sentEtag,
      cacheControl: res.headers.get("Cache-Control") ?? undefined,
      expires: res.headers.get("Expires") ?? undefined,
    };
  }
}
