import { afterEach, describe, expect, it, vi } from "vitest";
import type { SiteSnapshot } from "../../lib/siteFeed";

const snapshot: SiteSnapshot = ({
  nodes: [{ id: "a", node_type: "content", title: "A", slug: "a", markdown: "a" }],
  site: {}, tagSlugs: [], tagPages: {}, redirects: [],
} as unknown as SiteSnapshot);

async function sitemap(): Promise<string> {
  vi.resetModules();
  vi.doMock("../../lib/siteFeed", () => ({ fetchSiteSnapshot: async () => snapshot }));
  const { GET } = await import("./sitemap.xml");
  return (await (GET as unknown as (c: { request: Request }) => Promise<Response>)({ request: new Request("https://x.example/site/sitemap.xml") })).text();
}

describe("the sitemap", () => {
  afterEach(() => vi.doUnmock("../../lib/siteFeed"));

  it("always lists the graph page, the recent updates page and the articles", async () => {
    const xml = await sitemap();
    expect(xml).toContain("/site/links/graph/");
    expect(xml).toContain("/site/updates/recent/");
    expect(xml).toContain("/site/a</loc>");
  });
});
