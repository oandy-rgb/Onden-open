// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadAllEnhancers } from "@onden/markdown";
import { feedResponse } from "./_feedResponse";
import type { SiteSnapshot } from "../../lib/siteFeed";
import type { PublishedNode } from "../../lib/publishedNode";

const TITLE = `</title><script>alert(1)</script> & "q" ]]>`;
const BODY = "# t\n\nbefore ]]> <![CDATA[ after\n\n[x](https://x.example/?a=1&b=\"2\")";

async function feed(title: string, markdown: string, brand = "Garden") {
  const node = { id: "n1", node_type: "content", title, slug: "n1", markdown, updated_at: "2026-01-01T00:00:00Z" } as PublishedNode;
  const snapshot: SiteSnapshot = { nodes: [node], site: { brand }, tagSlugs: [], tagPages: {}, redirects: [] };
  const xml = await (await feedResponse({ snapshot, origin: "https://x.example", nodes: [node] })).text();
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  expect(doc.querySelector("parsererror")?.textContent ?? "").toBe("");
  return doc;
}

describe("feed XML with hostile text", () => {
  beforeAll(async () => { await loadAllEnhancers(); vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 }))); });

  it("a title with markup and a body with ]]> stay text", async () => {
    const doc = await feed(TITLE, BODY, TITLE);
    expect(doc.querySelector("item > title")!.textContent).toBe(TITLE);
    expect(doc.querySelector("channel > title")!.textContent).toBe(TITLE);
    expect(doc.querySelectorAll("script")).toHaveLength(0);
    expect(doc.getElementsByTagName("content:encoded")[0]!.textContent).toContain("before ]]&gt;");
  });

  it("characters XML does not allow are left out, so the feed still parses", async () => {
    const doc = await feed("a\u0001b\u000Bc\uFFFE\uD800d 😀", "# t\n\nx\u0008y\u001Fz", "br\u0000and");
    expect(doc.querySelector("item > title")!.textContent).toBe("abcd 😀");
    expect(doc.querySelector("channel > title")!.textContent).toBe("brand");
    expect(doc.getElementsByTagName("content:encoded")[0]!.textContent).toContain("xyz");
  });
});
