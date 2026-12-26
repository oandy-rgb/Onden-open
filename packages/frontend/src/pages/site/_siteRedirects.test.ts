// The site server asks only the API it was pointed at: a redirect from it is not followed, so another host's answer is
// never served as the site's own.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSiteSnapshot, headSiteMedia } from "../../lib/siteFeed";
import { loadSite } from "./_siteLoad";
import { GET } from "./search.idx/[...file]";

const THEIRS = JSON.stringify({ title: "not ours", home_node_id: null, payload: { nodes: [], edges: [], presentation: {} } });

/** An API that redirects elsewhere, as fetch shows it: followed unless the caller said otherwise. */
beforeEach(() => {
  vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
    if (init?.redirect === "error") throw new TypeError("unexpected redirect");
    if (init?.redirect === "manual") return new Response(null, { status: 302, headers: { location: "http://elsewhere.invalid/" } });
    return new Response(THEIRS, { status: 200 });
  });
});

describe("a redirect from the API is not followed", () => {
  it("when loading the site", async () => {
    expect((await loadSite()).kind).toBe("error");
  });

  it("when reading the snapshot for the feed and sitemap", async () => {
    expect(await fetchSiteSnapshot()).toBeNull();
  });

  it("when asking whether readers may fetch a file", async () => {
    expect(await headSiteMedia("m1")).toBeNull();
  });

  it("when passing the search index on", async () => {
    const res = await GET({ params: { file: "pagefind.js" }, request: new Request("http://site/") } as unknown as Parameters<typeof GET>[0]);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("not ours");
  });
});
