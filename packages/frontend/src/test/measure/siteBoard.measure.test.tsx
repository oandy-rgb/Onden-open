// Scope study only. Both paths start at the same already-served snapshot.
// No board membership, workspace reads, or new output in the published site.
import { gzipSync } from "node:zlib";
import { renderToString } from "react-dom/server";
import { beforeAll, expect, it } from "vitest";
import { loadAllEnhancers, sitePathFor } from "@onden/markdown";
import { defaultDesign } from "@onden/site";
import { ArticleFrame } from "../../components/siteFrame/SiteFrames";
import { readSiteData } from "../../components/siteFrame/siteModel";
import type { PublishedNode } from "../../lib/publishedNode";
import { boardTreePositions, computeBoardTree, DEFAULT_TREE_DEPTH, TREE_CARD_BUDGET } from "../../lib/boardTree";
import { FOLDED_CARD_H } from "../../lib/cardDisplay";
import { DEFAULT_CARD_W } from "../../lib/cardGeometry";

beforeAll(async () => { await loadAllEnhancers(); });

function notes(count: number, fanout: number): PublishedNode[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `n${i}`, parent_id: i ? `n${Math.floor((i - 1) / fanout)}` : null,
    node_type: "content", title: `課堂筆記第${i}篇`, slug: `lesson-${i}`, markdown: "內文",
    updated_at: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(),
  }));
}

function navigation(nodes: PublishedNode[]) {
  const design = defaultDesign();
  const data = readSiteData({ payload: { nodes, presentation: { design, site: { locale: "zh-TW" } } } });
  const article = renderToString(<ArticleFrame data={data} node={data.nodes[0]!} />);
  const tree = article.match(/<nav class="s-tree".*?<\/nav>/s)?.[0] ?? "";
  const paths = Array.from(tree.matchAll(/href="([^"]+)"/g), match => match[1]);
  // A site with no hierarchy draws no tree: it would repeat the home page's list.
  const drawn = nodes.some(node => node.parent_id) ? nodes : [];
  expect(paths.sort()).toEqual(drawn.map(node => sitePathFor(node.id, [node])).sort());
  return tree;
}

function outline(nodes: PublishedNode[], budget: number) {
  // The App's algorithm takes ContentNode. Supply an inert source and no
  // body; the only inputs needed here are id, parent and edit time.
  const entries = computeBoardTree({
    nodes: nodes.map(({ id, parent_id, updated_at, title, slug }) => ({
      id, parent_id, updated_at, title, slug, markdown: "", source_type: "manual", node_type: "content",
    })),
    rootId: "n0", depth: DEFAULT_TREE_DEPTH, choices: { open: [], closed: [] }, budget,
  });
  const positions = boardTreePositions(entries, () => FOLDED_CARD_H);
  const visible = entries.filter(entry => entry.kind === "note").map(entry => entry.id);
  const xs = [...positions.values()].map(point => point.x);
  const ys = [...positions.values()].map(point => point.y);
  expect(positions.size).toBe(entries.length);
  expect(entries.length).toBeLessThanOrEqual(budget);
  return {
    visible, more: entries.length - visible.length,
    width: positions.size ? Math.max(...xs) - Math.min(...xs) + DEFAULT_CARD_W : 0,
    height: positions.size ? Math.max(...ys) - Math.min(...ys) + FOLDED_CARD_H : 0,
  };
}

it.each([
  { count: 1, fanout: 1, desktop: 1, phone: 1 },
  { count: 9, fanout: 8, desktop: 9, phone: 9 },
  { count: 1000, fanout: 999, desktop: 9, phone: 9 },
  { count: 1000, fanout: 8, desktop: 73, phone: 29 },
  { count: 1000, fanout: 1, desktop: 3, phone: 3 },
])("measures $count served pages with up to $fanout children", ({ count, fanout, desktop, phone }) => {
  const nodes = notes(count, fanout);
  const tree = navigation(nodes);
  const size = (budget: number, expected: number) => {
    const { visible, ...box } = outline(nodes, budget);
    expect(visible).toHaveLength(expected);
    expect(new Set(visible).size).toBe(expected);
    return { notes: visible.length, ...box };
  };
  console.log(JSON.stringify({ count, fanout, html: Buffer.byteLength(tree), gzip: gzipSync(tree).length,
    desktop: size(TREE_CARD_BUDGET.desktop, desktop), phone: size(TREE_CARD_BUDGET.phone, phone) }));
});

it("a withdrawn parent cannot supply the missing branch or leave a phantom count", () => {
  const nodes = notes(4, 2);
  const remaining = nodes.filter(node => node.id !== "n1").map(node =>
    node.parent_id === "n1" ? { ...node, parent_id: null } : node);
  expect(outline(remaining, TREE_CARD_BUDGET.desktop)).toMatchObject({ visible: ["n0", "n2"], more: 0 });
  expect(outline(remaining.slice(1), TREE_CARD_BUDGET.desktop).visible).toEqual([]);
  const tree = navigation(remaining);
  expect(tree).not.toContain("/site/lesson-1");
  expect(tree).toContain("/site/lesson-3");
});
