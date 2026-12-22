// What a published page links to, and what it costs to find out: opening another edition of a large site must not
// parse every note's Markdown again, and the links read by the app's own rule.
import { renderToString } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as markdown from "@onden/markdown";
import { Connections } from "./SiteGraph";
import { articleLinks, type SiteData } from "./siteModel";
import type { PublishedNode } from "../templates/publishedCore";

vi.mock("@onden/markdown", async (original) => {
  const real = await original<typeof import("@onden/markdown")>();
  return { ...real, drawnWikilinks: vi.fn(real.drawnWikilinks) };
});

const note = (id: string, title: string, md: string, extra: Partial<PublishedNode> = {}): PublishedNode =>
  ({ id, node_type: "content", title, slug: id, markdown: md, created_at: "2026-02-03T04:00:00Z", ...extra });
const data = (nodes: PublishedNode[]): SiteData => ({ nodes, edges: [] } as unknown as SiteData);
const bigSite = (count: number) => Array.from({ length: count }, (_, i) => note(`n${i}`, `Note ${i}`, `# Note ${i}\n\nSee [[Note ${(i + 1) % count}]] and \`code\`.\n`.repeat(20)));

beforeAll(async () => { await markdown.loadAllEnhancers(); });

describe("the links of a published article", () => {
  it("opening another edition of the same text does not parse the Markdown of the site again", () => {
    const spy = vi.mocked(markdown.drawnWikilinks);
    spy.mockClear();
    const first = data(bigSite(60));
    articleLinks(first, first.nodes[0]!);
    // The next edition is a new array of new objects with the same text.
    const second = data(first.nodes.map((n) => ({ ...n })));
    const links = articleLinks(second, second.nodes[0]!);
    expect(links.outgoing.map((n) => n.id)).toEqual(["n1"]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("counts a link in a code block, as the app's backlinks and the stored edges do", () => {
    const site = data([note("a", "Alpha", "`[[Beta]]`\n\n```\n[[Gamma]]\n```"), note("b", "Beta", "b"), note("c", "Gamma", "c")]);
    expect(articleLinks(site, site.nodes[0]!).outgoing.map((n) => n.id).sort()).toEqual(["b", "c"]);
    expect(articleLinks(site, site.nodes[1]!).incoming.map((n) => n.id)).toEqual(["a"]);
  });

  it("tells two notes of one title apart by their folders in an article's connections", () => {
    const nodes = [
      note("hub", "Hub", "[[Twin]]"),
      note("f1", "Course A", "x"), note("f2", "Course B", "x"),
      note("t1", "Twin", "one", { parent_id: "f1" }), note("t2", "Twin", "two", { parent_id: "f2" }),
    ];
    const edges = [{ source_node_id: "hub", target_node_id: "t1" }, { source_node_id: "hub", target_node_id: "t2" }];
    const site = { ...data(nodes), edges } as SiteData;
    const html = renderToString(<Connections data={site} node={nodes[0]!} t={(key: string) => key} />);
    expect(html.match(/class="s-path"/g)).toHaveLength(2);
    expect(html).toContain("Course A");
    expect(html).toContain("Course B");
  });
});

describe("link previews", () => {
  it("a link written only in a code block takes none of the 50 preview places", async () => {
    const { previewTargetsOf } = await import("./siteModel");
    const targets = Array.from({ length: 60 }, (_, i) => note(`t${i}`, `Target ${i}`, "x"));
    const fence = "```\n" + targets.map((t) => `[[${t.title}]]`).join(" ") + "\n```\n\nReal [[Target 59]].";
    const page = note("page", "Page", fence);
    expect(previewTargetsOf(page, [page, ...targets], []).map((n) => n.id)).toEqual(["t59"]);
  });
});
