// Every line the board draws is solid: dashed strokes are repainted on every frame
// of a pan and made a large board crawl on a tablet. Kinds differ by colour and weight.

import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Edge } from "@xyflow/react";
vi.mock("../hooks/useBoardTreeSettings", () => ({ useBoardTreeSettings: () => ({ settings: { mode: "auto" }, save: vi.fn() }) }));
vi.mock("../hooks/useBoardDisplaySettings", () => ({ useBoardDisplaySettings: () => ({ settings: {}, save: vi.fn() }) }));
vi.mock("../lib/edgeKinds", async (original) => ({ ...(await original<typeof import("../lib/edgeKinds")>()), useEdgeKinds: () => ({ color: () => "#888888", label: (kind: string) => kind }) }));
import { useGraphLayout } from "../hooks/useGraphLayout";
import { useBoardTree } from "../hooks/useBoardTree";
import type { Canvas } from "../lib/api";
import type { ContentNode } from "@onden/contract";

const note = (id: string, parent: string | null = null, tags: string[] = []): ContentNode =>
  ({ id, title: id, slug: id, markdown: "", node_type: "content", source_type: "manual", parent_id: parent, hidden: false, label_tag_ids: tags,
    updated_at: "2026-11-30T10:00:00Z" }) as unknown as ContentNode;
const dashed = (edges: readonly Edge[]) => edges.filter((e) => {
  const style = (e.style ?? {}) as Record<string, unknown>;
  return !!style.strokeDasharray || !!style["stroke-dasharray"];
}).map((e) => e.id);

describe("board lines are solid", () => {
  // A parent line, a typed link, a shared-tag hint, and a parent with more sub-notes than the tree shows.
  const kids = Array.from({ length: 10 }, (_, i) => note(`k${i}`, "r"));
  const nodes = [note("r", null, ["t"]), note("p", null, ["t"]), note("c", "p"), ...kids];
  const board: Canvas = { id: "r", title: "r", created_at: "", updated_at: "", data: { nodes: nodes.map((n, i) => ({ nodeId: n.id, x: i * 300, y: 0, width: 260, height: 200 })) } };
  const draw = () => renderHook(() => {
    const layout = useGraphLayout({
      nodes, edges: [{ id: "e1", source_node_id: "p", target_node_id: "r", edge_type: "supports", status: "active", origin: "manual" }],
      activeCanvas: board, mode: "notes", notesView: "canvas", selectedNode: nodes[0]!, selectedId: "r",
      graphLocalMode: false, canvasSearch: "", showTagEdges: true, tags: [{ id: "t", name: "t" }],
    });
    const tree = useBoardTree({ activeCanvas: board, nodes, tags: [], shown: true });
    return tree.decorate(layout.displayGraphNodes, layout.displayGraphEdges).edges;
  }).result.current;

  it("draws parent lines, link lines, tag hints and the tree's \"more\" lines without a dash", () => {
    const edges = draw();
    expect(edges.some((e) => e.id.startsWith("parent-"))).toBe(true);
    expect(edges.some((e) => e.id.startsWith("tag-"))).toBe(true);
    expect(edges.some((e) => e.id === "e1")).toBe(true);
    expect(edges.some((e) => e.id.startsWith("tree-"))).toBe(true);
    expect(dashed(edges)).toEqual([]);
  });

  it("the check sees a dash when one is added (negative control)", () => {
    const edges = draw();
    const withDash = edges.map((e, i) => (i === 0 ? { ...e, style: { ...e.style, strokeDasharray: "5 3" } } : e));
    expect(dashed(withDash)).toEqual([edges[0]!.id]);
  });
});
