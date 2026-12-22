import { expect, it } from "vitest";
import { graphSample } from "../../../../scripts/bench/site-graph.mts";

const page = (slug: string, title: string, markdown = "") => ({
  id: `internal-${slug}`, slug, title, markdown, tags: ["tag"], node_type: "content" as const,
});
const edge = (from: string, to: string) => ({
  source_node_id: `internal-${from}`, target_node_id: `internal-${to}`, edge_type: "knowledge_link" as const,
});

it("counts each direction once and only direct neighbors, including text-only links", () => {
  const nodes = [page("a", "甲", "[[乙]] [[乙]] [[甲]]"), page("b", "乙", "[[甲]] [[丙]]"), page("c", "丙")];
  const edges = [edge("a", "b"), edge("a", "b"), edge("c", "c")];
  const { site, neighbors } = graphSample({ payload: { nodes, edges } });
  expect(site.links).toEqual([[1, 0], [0, 1], [1, 2]]);
  expect(neighbors).toEqual([new Set([1]), new Set([0, 2]), new Set([1])]);
});

it("drops missing endpoints, keeps isolated pages and carries no extra fields across snapshots", () => {
  const a = page("a", "甲", "body [[乙]]");
  const edges = [edge("a", "b"), edge("b", "a")];
  expect(graphSample({ payload: { nodes: [a, page("b", "乙")], edges } }).site.links).toHaveLength(2);
  expect(graphSample({ payload: { nodes: [a], edges } })).toEqual({
    site: { pages: [{ title: "甲", href: "/site/a" }], links: [] }, neighbors: [new Set()],
  });
});

it("does not truncate the hub to the preview card limit", () => {
  const nodes = Array.from({ length: 61 }, (_, i) => page(`p${i}`, `篇${i}`, i ? "[[篇0]]" : ""));
  expect(graphSample({ payload: { nodes } }).neighbors[0]?.size).toBe(60);
});
