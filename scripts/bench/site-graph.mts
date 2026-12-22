import { gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { articleLinks, notePath, readSiteData, type SiteSnapshot } from "../../packages/frontend/src/components/siteFrame/siteModel.ts";

// Count directed edges in destination order for comparison with the original
// measurements. The production index supplies both directions without excerpts.
export function graphSample(snapshot: SiteSnapshot) {
  const data = readSiteData(snapshot);
  const { nodes } = data;
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const pages = nodes.map(n => ({ title: n.title, href: notePath(nodes, n.slug) }));
  const links: [number, number][] = [];
  const neighbors = nodes.map(() => new Set<number>());
  nodes.forEach((node, to) => {
    const { incoming, outgoing } = articleLinks(data, node);
    for (const source of incoming) {
      const from = index.get(source.id)!;
      links.push([from, to]);
      neighbors[to]!.add(from);
    }
    for (const target of outgoing) neighbors[to]!.add(index.get(target.id)!);
  });
  return { site: { pages, links }, neighbors };
}

function measure(snapshot: SiteSnapshot) {
  const { site, neighbors } = graphSample(snapshot);
  const degrees = neighbors.map(n => n.size).sort((a, b) => a - b);
  const lists = neighbors.map(ids => {
    const anchors = [...ids].map(i => {
      const { title, href } = site.pages[i]!;
      return createElement("a", { href }, title);
    });
    return Buffer.byteLength(renderToStaticMarkup(createElement("nav", null, ...anchors)));
  });
  const json = JSON.stringify(site);
  return {
    pages: site.pages.length, links: site.links.length,
    medianDegree: degrees[Math.floor(degrees.length / 2)], maxDegree: degrees.at(-1),
    maxNavBytes: Math.max(...lists), totalNavBytes: lists.reduce((a, b) => a + b, 0),
    jsonBytes: Buffer.byteLength(json), gzipBytes: gzipSync(json).length,
  };
}

function sample(count: number, shape: "ring" | "hub" | "dense" | "empty"): SiteSnapshot {
  const title = (i: number) => `課堂筆記第${i}篇`;
  const nodes = Array.from({ length: count }, (_, i) => {
    const out = shape === "dense" ? 10 : shape === "empty" || (shape === "hub" && i === 0) ? 0 : 1;
    const markdown = Array.from({ length: out }, (_, offset) =>
      `[[${title(shape === "hub" ? 0 : (i + offset + 1) % count)}]]`).join(" ");
    return { id: String(i), slug: `lesson-${i}`, title: title(i), node_type: "content" as const, markdown };
  });
  return { payload: { nodes } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const shape of ["empty", "ring", "hub", "dense"] as const) {
    console.log(shape, JSON.stringify(measure(sample(1000, shape))));
  }
}
