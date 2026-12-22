import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSiteSnapshot } from "./siteFeed";

const serve = (reading: Record<string, unknown>) => vi.stubGlobal("fetch", vi.fn(async () =>
  new Response(JSON.stringify({ payload: { nodes: [], presentation: { design: { v: 3, reading } } } }), { status: 200 })));

describe("fetchSiteSnapshot", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("carries the design's space layout switch, which the sitemap lists the graph page by", async () => {
    serve({ cover: false, preview: false, space: true });
    expect((await fetchSiteSnapshot())?.space).toBe(true);
    serve({ cover: false, preview: false, space: false });
    expect((await fetchSiteSnapshot())?.space).toBeFalsy();
  });
});
