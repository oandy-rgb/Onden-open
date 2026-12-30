import { describe, it, expect } from "vitest";
import type { ContentNode } from "../../lib/api";
import { capGraphNodes, GRAPH_NODE_CAP } from "./graphCap";
import { foldFolders, keepPlaces } from "./graphFolders";
import { graphLines } from "./graphVisibility";

const note = (id: string, parent_id?: string) => ({ id, title: id, ...(parent_id ? { parent_id } : {}) }) as ContentNode;
// course ─ week ─ day, and a note outside that links to the day note.
const nodes = [note("course"), note("week", "course"), note("day", "week"), note("other")];
const edges = [{ source_node_id: "other", target_node_id: "day", edge_type: "knowledge_link", status: "active" }] as never[];
const fold = (choices: [string, boolean][] = [], reveal: string[] = []) =>
  foldFolders(nodes, graphLines(nodes, edges, []), new Map(choices), reveal);
const ids = (r: { nodes: ContentNode[] }) => r.nodes.map((n) => n.id);

describe("folders in the graph", () => {
  it("draws a folder as one point that counts every note inside, and moves its links to that point", () => {
    const r = fold();
    expect(ids(r)).toEqual(["course", "other"]);
    expect(r.folders.get("course")).toEqual({ open: false, count: 2 });
    expect(r.lines).toEqual([{ source: "other", target: "course", type: "knowledge_link" }]);
  });

  it("opens one level at a time, and closes again", () => {
    const open = fold([["course", true]]);
    expect(ids(open)).toEqual(["course", "week", "other"]);
    expect(open.folders.get("week")).toEqual({ open: false, count: 1 });
    expect(open.lines).toContainEqual({ source: "other", target: "week", type: "knowledge_link" });
    expect(ids(fold([["course", true], ["week", true]]))).toEqual(["course", "week", "day", "other"]);
    expect(ids(fold([["course", false], ["week", true]]))).toEqual(["course", "other"]);
  });

  it("opens the folders around the note being looked for, unless the person closed one", () => {
    expect(ids(fold([], ["day"]))).toEqual(["course", "week", "day", "other"]);
    expect(ids(fold([["week", false]], ["day"]))).toEqual(["course", "week", "other"]);
  });

  it("drops lines that fold into their own folder and draws doubled ones once", () => {
    const linked = [note("f"), note("a", "f"), note("b", "f"), note("o")];
    const lines = ["a", "b"].map((s) => ({ source: s, target: "o", type: "knowledge_link" }));
    const r = foldFolders(linked, [...lines, { source: "a", target: "b", type: "knowledge_link" }], new Map(), []);
    expect(r.lines).toEqual([{ source: "f", target: "o", type: "knowledge_link" }]);
  });

  it("never loses notes to a parent chain that loops", () => {
    const loop = [note("a", "b"), note("b", "a")];
    expect(foldFolders(loop, [], new Map(), []).nodes).toHaveLength(2);
  });

  it(`folds before the ${GRAPH_NODE_CAP}-point cap, and an opened big folder is still cut at it`, () => {
    const many = [note("f"), ...Array.from({ length: 500 }, (_, i) => note(`k${i}`, "f")), note("o")];
    const closed = foldFolders(many, [], new Map(), []);
    expect(capGraphNodes(closed.nodes)).toMatchObject({ total: 2, capped: false });
    const opened = foldFolders(many, [], new Map([["f", true]]), []);
    const capped = capGraphNodes(opened.nodes, GRAPH_NODE_CAP, "k499");
    expect(capped.shown).toHaveLength(GRAPH_NODE_CAP);
    expect(capped.shown.map((n) => n.id)).toContain("k499");
    expect(capped.total).toBe(502);
  });
});

describe("opening a folder keeps the picture still", () => {
  it("pins every point already drawn where it is and starts new ones beside the folder", () => {
    const places = new Map([["f", { x: 10, y: 20 }], ["o", { x: -50, y: 0 }]]);
    const [f, o, a, b] = keepPlaces([{ id: "f" }, { id: "o" }, { id: "a" }, { id: "b" }], places, "f");
    expect(f).toMatchObject({ x: 10, y: 20, fx: 10, fy: 20 });
    expect(o).toMatchObject({ fx: -50, fy: 0 });
    for (const child of [a!, b!]) {
      expect(child).not.toHaveProperty("fx");
      expect(Math.hypot((child as { x: number }).x - 10, (child as { y: number }).y - 20)).toBeLessThan(40);
    }
    expect(a).not.toEqual(b);
  });
});
