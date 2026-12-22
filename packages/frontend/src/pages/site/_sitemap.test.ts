import { afterEach, describe, expect, it, vi } from "vitest";
import type { SiteSnapshot } from "../../lib/siteFeed";

const snapshot = (space: boolean): SiteSnapshot => ({
  nodes: [{ id: "a", node_type: "content", title: "A", slug: "a", markdown: "a" }],
  site: {}, space, tagSlugs: [], tagPages: {}, redirects: [],
} as unknown as SiteSnapshot);

async function sitemap(space: boolean): Promise<string> {
  vi.resetModules();
  vi.doMock("../../lib/siteFeed", () => ({ fetchSiteSnapshot: async () => snapshot(space) }));
  const { GET } = await import("./sitemap.xml");
  return (await (GET as unknown as (c: { request: Request }) => Promise<Response>)({ request: new Request("https://x.example/site/sitemap.xml") })).text();
}

describe("the sitemap", () => {
  afterEach(() => vi.doUnmock("../../lib/siteFeed"));

  it("lists the graph page only for a site with the space layout", async () => {
    expect(await sitemap(true)).toContain("/site/links/graph/");
    expect(await sitemap(false)).not.toContain("/site/links/graph/");
  });

  it("always lists the recent updates page and the articles", async () => {
    const xml = await sitemap(false);
    expect(xml).toContain("/site/updates/recent/");
    expect(xml).toContain("/site/a</loc>");
  });
});
