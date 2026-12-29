import { PROPS_SEED } from "../../test/helpers/propsConfig";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, cleanup, fireEvent, screen } from "@testing-library/react";
const capture = vi.hoisted(() => ({ props: {} as Record<string, unknown>, ref: { current: null as unknown }, view: { calls: [] as unknown[][] } }));
vi.mock("react-force-graph-2d", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    default: forwardRef((props: Record<string, unknown>, ref) => {
      capture.props = props;
      // The real component hands out its engine here; tests plug one into capture.ref.
      useImperativeHandle(ref, () => ({
        d3Force: (...args: unknown[]) => (capture.ref.current as { d3Force?: (...a: unknown[]) => unknown } | null)?.d3Force?.(...args),
        d3ReheatSimulation: () => (capture.ref.current as { d3ReheatSimulation?: () => void } | null)?.d3ReheatSimulation?.(),
        zoom: (...args: unknown[]) => capture.view.calls.push(["zoom", ...args]),
        centerAt: (...args: unknown[]) => capture.view.calls.push(["centerAt", ...args]),
      }));
      return <canvas />;
    }),
  };
});
vi.mock("../../lib/api", async (original) => ({ ...await original<typeof import("../../lib/api")>(), apiFetch: vi.fn(async () => ({ ok: true, json: async () => [] })) }));
import AllCardsGraph from "./AllCardsGraph";
import type { ContentNode, Tag } from "../../lib/api";
import { linkTuning } from "./graphRoleForce";
import { registerNoteSwitchModule } from "../../lib/nodeTags";
let resize: ResizeObserverCallback;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { capture.ref.current = null; capture.view.calls = []; cleanup(); vi.unstubAllGlobals(); });
const nodes = [{ id: "one", title: "One" }, { id: "two", title: "Two" }] as ContentNode[];
const edges: [] = [];
const tags: [] = [];
function setSize(width: number, height: number) {
  act(() => resize([{ contentRect: { width, height } }] as ResizeObserverEntry[], {} as ResizeObserver));
}
it("uses the available pane size after mount and resize, not the whole browser", () => {
  render(<AllCardsGraph nodes={nodes} edges={edges} tags={tags} selectedNodeId={null} onNodeClick={() => {}} />);
  setSize(580, 450);
  expect(capture.props.width).toBe(580);
  expect(capture.props.height).toBe(450);
  setSize(320, 360);
  expect(capture.props.width).toBe(320);
  expect(capture.props.height).toBe(360);
});
describe("selection preserves the force layout", () => {
  it("keeps the same engine objects when selecting an already visible node", () => {
    const linked = [{ source_node_id: "one", target_node_id: "two", edge_type: "knowledge_link", status: "active" }] as never[];
    const props = { nodes, edges: linked, tags, onNodeClick: vi.fn() };
    const { rerender } = render(<AllCardsGraph {...props} selectedNodeId="one" />);
    setSize(580, 450);
    const graph = capture.props.graphData;
    rerender(<AllCardsGraph {...props} selectedNodeId="two" />);
    expect(capture.props.graphData).toBe(graph);
  });
});
it("frames the graph again once the layout settles", () => {
  render(<AllCardsGraph nodes={nodes} edges={edges} tags={tags} selectedNodeId={null} onNodeClick={() => {}} />);
  setSize(580, 450);
  // The early fit catches the layout mid-spread; the settled fit re-frames it.
  expect(typeof capture.props.onEngineStop).toBe("function");
});
it("draws link arrows only when asked (the info panel's graph)", () => {
  const props = { nodes, edges, tags, selectedNodeId: null, onNodeClick: () => {} };
  const { rerender } = render(<AllCardsGraph {...props} />);
  setSize(580, 450);
  expect(capture.props.linkDirectionalArrowLength).toBe(0);
  rerender(<AllCardsGraph {...props} arrows />);
  expect(capture.props.linkDirectionalArrowLength).toBe(4);
  expect(capture.props.linkDirectionalArrowRelPos).toBe(1);
});

describe("focus (the graph page's 「完整關係」)", () => {
  const kids = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `k${i}`, title: `Kid ${i}`, parent_id: "me" })) as ContentNode[];
  const family = (n: number) => [{ id: "me", title: "Me" }, { id: "up", title: "Up" }, { id: "to", title: "To" }, { id: "from", title: "From" }, ...kids(n)] as ContentNode[];
  const rolesFor = (n: number) => ({
    up: "parent", to: "out", from: "in", ...Object.fromEntries(kids(n).map((k) => [k.id, "child"])),
  } as Record<string, "parent" | "in" | "out" | "child">);
  const graphNodes = () => (capture.props.graphData as { nodes: Record<string, unknown>[]; links: Record<string, unknown>[] }).nodes;
  const props = (n: number) => ({ nodes: family(n), edges, tags, selectedNodeId: "me", onNodeClick: vi.fn(), arrows: true, focus: { centerId: "me", roles: rolesFor(n) } });

  it("pins the centre at the origin and the parent straight above it", () => {
    render(<AllCardsGraph {...props(2)} />);
    setSize(580, 450);
    const byId = Object.fromEntries(graphNodes().map((n) => [n.id, n]));
    expect(byId.me).toMatchObject({ fx: 0, fy: 0 });
    expect(byId.up).toMatchObject({ fx: 0 });
    expect(byId.up!.fy).toBeLessThan(0);
    expect(byId.to!.fx).toBeUndefined();
  });

  it("installs a role force that pulls in left, out right and sub-notes down", () => {
    const d3Force = vi.fn();
    const { rerender } = render(<AllCardsGraph {...props(2)} />);
    setSize(580, 450);
    // The mock graph has no engine; give the ref one and re-run the effect with a new data set.
    capture.ref.current = { d3Force, d3ReheatSimulation: vi.fn() };
    rerender(<AllCardsGraph {...props(3)} />);
    const [name, force] = d3Force.mock.calls.find(([n, f]) => n === "role" && f)!;
    expect(name).toBe("role");
    const sim = Object.fromEntries(["from", "to", "k0"].map((id) => [id, { id, x: 0, y: 0, vx: 0, vy: 0 }]));
    force.initialize(Object.values(sim));
    force(1);
    expect(sim.from!.vx).toBeLessThan(0);
    expect(sim.to!.vx).toBeGreaterThan(0);
    expect(sim.k0!.vy).toBeGreaterThan(0);
    expect(sim.k0!.vx).toBe(0);
  });

  it("draws up to eight sub-notes as they are", () => {
    render(<AllCardsGraph {...props(8)} />);
    setSize(580, 450);
    expect(graphNodes().filter((n) => String(n.id).startsWith("k"))).toHaveLength(8);
    expect(graphNodes().some((n) => n.group)).toBe(false);
  });

  it("folds more than eight into one 「子筆記 N」 point that a click unfolds", () => {
    const onNodeClick = vi.fn();
    render(<AllCardsGraph {...props(9)} onNodeClick={onNodeClick} />);
    setSize(580, 450);
    expect(graphNodes().filter((n) => String(n.id).startsWith("k"))).toHaveLength(0);
    const group = graphNodes().find((n) => n.group)!;
    expect(group.label).toBe("Sub-notes 9");
    expect((capture.props.graphData as { links: Record<string, unknown>[] }).links).toContainEqual({ source: "me", target: group.id, type: "parent" });
    act(() => (capture.props.onNodeClick as (n: unknown) => void)(group));
    expect(onNodeClick).not.toHaveBeenCalled();
    expect(graphNodes().filter((n) => String(n.id).startsWith("k"))).toHaveLength(9);
    expect(graphNodes().some((n) => n.group)).toBe(false);
  });

  it("opens an ordinary node through onNodeClick", () => {
    const onNodeClick = vi.fn();
    render(<AllCardsGraph {...props(2)} onNodeClick={onNodeClick} />);
    setSize(580, 450);
    act(() => (capture.props.onNodeClick as (n: unknown) => void)({ id: "to" }));
    expect(onNodeClick).toHaveBeenCalledWith("to");
  });

  it("leaves the plain graph alone without focus", () => {
    render(<AllCardsGraph nodes={family(9)} edges={edges} tags={tags} selectedNodeId={null} onNodeClick={() => {}} />);
    setSize(580, 450);
    expect(graphNodes().some((n) => "fx" in n || n.group)).toBe(false);
  });
});

describe("tag lines (a note and each tag it carries)", () => {
  const tagNode = (id: string, extra: Partial<ContentNode> = {}) => ({ id, title: id, node_type: "class_tag", ...extra }) as ContentNode;
  const tag = (id: string, extra: Partial<Tag> = {}) => ({ id, name: id, color: null, schema_id: null, ...extra }) as Tag;
  const note = (id: string, extra: Partial<ContentNode> = {}) => ({ id, title: id, node_type: "content", ...extra }) as ContentNode;
  const draw = (ns: ContentNode[], ts: Tag[]) => {
    render(<AllCardsGraph nodes={ns} edges={[]} tags={ts} selectedNodeId={null} onNodeClick={() => {}} />);
    setSize(580, 450);
    return (capture.props.graphData as { links: { source: string; target: string; type: string }[] }).links.filter((l) => l.type === "tag");
  };

  it("draws one line for a note with one tag", () => {
    expect(draw([note("n", { class_tag_ids: ["windows"] }), tagNode("windows")], [tag("windows")]))
      .toEqual([{ source: "n", target: "windows", type: "tag" }]);
  });

  it("draws one line per tag when a note has several, class and label tags alike", () => {
    const links = draw(
      [note("n", { class_tag_ids: ["a"], label_tag_ids: ["b", "c"] }), tagNode("a"), tagNode("b"), tagNode("c")],
      [tag("a"), tag("b"), tag("c")],
    );
    expect(links.map((l) => l.target).sort()).toEqual(["a", "b", "c"]);
  });

  it("leaves out hidden, system and note-switch tags, and tags that are not drawn", () => {
    registerNoteSwitchModule("switchy");
    const links = draw(
      [note("n", { class_tag_ids: ["hid", "sys", "sw", "gone", "ok"] }), tagNode("hid"), tagNode("sys"), tagNode("sw"), tagNode("ok")],
      [tag("hid", { hidden: true }), tag("sys", { reserved_key: "workspace-config" }), tag("sw", { schema_module: "switchy" }), tag("gone"), tag("ok")],
    );
    expect(links.map((l) => l.target)).toEqual(["ok"]);
  });

  it("draws no line to a tag that is the note's parent (the tree line is there)", () => {
    expect(draw([note("n", { class_tag_ids: ["t"], parent_id: "t" }), tagNode("t")], [tag("t")])).toEqual([]);
  });

  it("keeps a line only while both ends are drawn (a hidden note takes its lines with it)", () => {
    expect(draw([note("n", { class_tag_ids: ["t"], hidden: true }), tagNode("t")], [tag("t")])).toEqual([]);
  });

  it("styles them apart: a solid, thinner line, listed in the legend as 「tag」, and counted for the screen-reader list", () => {
    const { container } = render(<AllCardsGraph nodes={[note("n", { class_tag_ids: ["t"] }), tagNode("t")]} edges={[]} tags={[tag("t")]} selectedNodeId={null} onNodeClick={() => {}} />);
    setSize(580, 450);
    const link = { type: "tag" } as never;
    // A dashed line costs a tablet's GPU several times a solid one; the kind is told apart by colour and width.
    expect(capture.props.linkLineDash).toBeUndefined();
    expect((capture.props.linkWidth as (l: never) => number)(link)).toBeLessThan(1.2);
    expect(container.querySelector(".all-cards-graph-legend")?.textContent).toContain("tag");
    expect(container.querySelector(".u-sr-only")?.textContent).toContain("n, 1 links");
  });

  it("gives tag lines a longer, weaker pull than ordinary lines", () => {
    const links = [
      { source: "a", target: "t", type: "tag" }, { source: "b", target: "t", type: "tag" },
      { source: "a", target: "b", type: "knowledge_link" },
    ];
    const tuning = linkTuning(links);
    expect(tuning.distance(links[0]!)).toBeGreaterThan(tuning.distance(links[2]!));
    expect(tuning.strength(links[0]!)).toBeLessThan(tuning.strength(links[2]!));
  });
});

it("leaves out the machinery tags (#task, #page) and hidden tags but keeps the person's tags", () => {
  const classTags = [
    { id: "mine", title: "作業", node_type: "class_tag" },
    { id: "task", title: "task", node_type: "class_tag" },
    { id: "mod", title: "task", node_type: "class_tag" },
    { id: "gone", title: "book", node_type: "class_tag", hidden: true },
    // The note carries every tag, so only the kind of tag decides (an empty tag or a lone note is left out anyway).
    { id: "note", title: "筆記", node_type: "content", class_tag_ids: ["mine", "task", "mod", "gone"] },
  ] as ContentNode[];
  const tagRows = [
    { id: "mine", name: "作業" },
    { id: "task", name: "task", reserved_key: "task" },
    { id: "mod", name: "task", schema_module: "tasks" },
    { id: "gone", name: "book", hidden: true },
  ] as Tag[];
  render(<AllCardsGraph nodes={classTags} edges={[]} tags={tagRows} selectedNodeId={null} onNodeClick={() => {}} />);
  setSize(580, 450);
  const ids = (capture.props.graphData as { nodes: Array<{ id: string }> }).nodes.map((n) => n.id).sort();
  expect(ids).toEqual(["mine", "note"]);
});

describe("tap to light, tap again to open (the whole-workspace graph)", () => {
  const ns = [{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c", title: "C" }] as ContentNode[];
  const es = [{ source_node_id: "a", target_node_id: "b", edge_type: "knowledge_link", status: "active" }] as never[];
  const tap = (id: string) => act(() => (capture.props.onNodeClick as (n: unknown) => void)({ id }));

  it("draws the unlinked note too, and the first tap opens nothing", () => {
    const onNodeClick = vi.fn();
    render(<AllCardsGraph nodes={ns} edges={es} tags={tags} selectedNodeId={null} onNodeClick={onNodeClick} />);
    setSize(580, 450);
    expect((capture.props.graphData as { nodes: { id: string }[] }).nodes.map((n) => n.id).sort()).toEqual(["a", "b", "c"]);
    tap("a");
    expect(onNodeClick).not.toHaveBeenCalled();
    tap("a");
    expect(onNodeClick).toHaveBeenCalledWith("a");
  });

  it("a tap on another point only moves the light; a tap on the background puts it out", () => {
    const onNodeClick = vi.fn();
    render(<AllCardsGraph nodes={ns} edges={es} tags={tags} selectedNodeId={null} onNodeClick={onNodeClick} />);
    setSize(580, 450);
    tap("a"); tap("b");
    expect(onNodeClick).not.toHaveBeenCalled();
    act(() => (capture.props.onBackgroundClick as () => void)());
    tap("b");
    expect(onNodeClick).not.toHaveBeenCalled();
  });

  it("the 「顯示」 menu appears only when something was left out", () => {
    const { container, rerender } = render(<AllCardsGraph nodes={ns} edges={es} tags={tags} selectedNodeId={null} onNodeClick={() => {}} />);
    setSize(580, 450);
    expect(container.querySelector(".all-cards-graph-display")).not.toBeNull();
    rerender(<AllCardsGraph nodes={ns.slice(0, 2)} edges={es} tags={tags} selectedNodeId={null} onNodeClick={() => {}} />);
    expect(container.querySelector(".all-cards-graph-display")).toBeNull();
  });
});

describe("the open note and the tap area", () => {
  const ns = [{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "open", title: "Open" }] as ContentNode[];
  const es = [{ source_node_id: "a", target_node_id: "b", edge_type: "knowledge_link", status: "active" }] as never[];

  it("still draws the open note when it has no link", () => {
    render(<AllCardsGraph nodes={ns} edges={es} tags={tags} selectedNodeId="open" onNodeClick={() => {}} />);
    setSize(580, 450);
    expect((capture.props.graphData as { nodes: { id: string }[] }).nodes.map((n) => n.id).sort()).toEqual(["a", "b", "open"]);
  });

  it("makes the tap area as large as the drawn point (a big tag is not a background tap at its edge)", () => {
    const tagNode = { id: "t", title: "T", node_type: "class_tag" } as ContentNode;
    render(<AllCardsGraph nodes={[tagNode, ...ns]} edges={es} tags={tags} selectedNodeId={null} onNodeClick={() => {}} />);
    setSize(580, 450);
    const ctx = { fillStyle: "", beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(), arc: vi.fn(), fill: vi.fn() };
    (capture.props.nodePointerAreaPaint as (...a: unknown[]) => void)({ id: "a", x: 0, y: 0, lines: 40 }, "#123", ctx, 1);
    const radius = ctx.arc.mock.calls[0]![2] as number;
    expect(radius).toBeGreaterThanOrEqual(12);
    (capture.props.nodePointerAreaPaint as (...a: unknown[]) => void)({ id: "t", x: 0, y: 0, tag: true, lines: 40 }, "#123", ctx, 1);
    expect(ctx.moveTo.mock.calls[0]![1]).toBeLessThanOrEqual(-16);
    expect(ctx.fill).toHaveBeenCalledTimes(2);
  });
});

describe("every note is on the picture, framed, and named without overlap", () => {
  const seed = PROPS_SEED;
  const rng = (() => { let x = Math.max(1, seed % 2147483647); return () => (x = (x * 48271) % 2147483647) / 2147483647; })();
  type Fg = { nodes: { id: string; label: string; x?: number; y?: number; lines?: number; rank?: number }[] };
  const randomWorkspace = () => {
    const count = 20 + Math.floor(rng() * 60);
    const ns = Array.from({ length: count }, (_, i) => ({ id: `n${i}`, title: `筆記 ${i} ${"長".repeat(Math.floor(rng() * 12))}` })) as ContentNode[];
    const es = Array.from({ length: Math.floor(count * 0.6) }, () => ({
      source_node_id: `n${Math.floor(rng() * count / 2)}`, target_node_id: `n${Math.floor(rng() * count / 2)}`, edge_type: "knowledge_link", status: "active",
    })).filter((e) => e.source_node_id !== e.target_node_id) as never[];
    return { ns, es };
  };
  /** One frame in the order the library runs it: before, every point, after. */
  const paintFrame = (graph: Fg, ctx: CanvasRenderingContext2D, scale: number) => {
    const call = (name: string, ...args: unknown[]) => (capture.props[name] as ((...a: unknown[]) => void) | undefined)?.(...args);
    call("onRenderFramePre", ctx, scale);
    for (const n of graph.nodes) call("nodeCanvasObject", n, ctx, scale);
    call("onRenderFramePost", ctx, scale);
  };
  const canvas = () => {
    const writes: { text: string; x: number; y: number }[] = [];
    const calls: ("point" | "name")[] = [];
    const ctx = {
      font: "", textAlign: "", textBaseline: "", fillStyle: "", strokeStyle: "", lineWidth: 0, globalAlpha: 1,
      beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {}, fill: () => calls.push("point"), stroke() {}, strokeText() {},
      measureText: (text: string) => ({ width: text.length * 11 }),
      fillText: (text: string, x: number, y: number) => { calls.push("name"); writes.push({ text, x, y }); },
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, writes, calls };
  };

  it(`draws unlinked notes (seed ${seed}), frames every point inside the pane, and writes no two names over each other`, () => {
    const { ns, es } = randomWorkspace();
    const linkedIds = new Set(es.flatMap((e: { source_node_id: string; target_node_id: string }) => [e.source_node_id, e.target_node_id]));
    const loose = ns.filter((n) => !linkedIds.has(n.id));
    expect(loose.length).toBeGreaterThan(0);
    render(<AllCardsGraph nodes={ns} edges={es} tags={tags} selectedNodeId={ns[0]!.id} onNodeClick={() => {}} />);
    setSize(390, 640);
    const graph = capture.props.graphData as Fg;
    expect(loose.every((n) => graph.nodes.some((g) => g.id === n.id))).toBe(true);

    // Stand in for the engine: scatter the points, then let the settled fit run.
    for (const n of graph.nodes) { n.x = (rng() - 0.5) * 900; n.y = (rng() - 0.5) * 500; }
    act(() => (capture.props.onEngineStop as () => void)());
    const zoom = capture.view.calls.find((c) => c[0] === "zoom")![1] as number;
    const [cx, cy] = capture.view.calls.find((c) => c[0] === "centerAt")!.slice(1) as number[];
    for (const n of graph.nodes) {
      const sx = (n.x! - cx!) * zoom + 195, sy = (n.y! - cy!) * zoom + 320;
      expect(sx - 4 * zoom).toBeGreaterThanOrEqual(0); expect(sx + 4 * zoom).toBeLessThanOrEqual(390);
      expect(sy - 4 * zoom).toBeGreaterThanOrEqual(0); expect(sy + 4 * zoom).toBeLessThanOrEqual(640);
    }

    // Paint one frame close enough to name every point: names written must not intersect.
    const { ctx, writes } = canvas();
    const scale = 2;
    paintFrame(graph, ctx, scale);
    expect(writes.length).toBeGreaterThan(0);
    const boxes = writes.map((w) => ({ l: w.x - w.text.length * 11 / scale / 2, r: w.x + w.text.length * 11 / scale / 2, t: w.y, b: w.y + 11 / scale }));
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!, b = boxes[j]!;
      expect(a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t, `names ${i} and ${j} overlap`).toBe(false);
    }
  });

  it("writes every name after the last point, so no point covers a name", () => {
    const ns = [{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c", title: "C" }] as ContentNode[];
    const es = [{ source_node_id: "a", target_node_id: "b", edge_type: "knowledge_link", status: "active" }] as never[];
    render(<AllCardsGraph nodes={ns} edges={es} tags={tags} selectedNodeId="a" onNodeClick={() => {}} />);
    setSize(580, 450);
    const graph = capture.props.graphData as Fg;
    graph.nodes.forEach((n, i) => { n.x = i * 100; n.y = 0; });
    const { ctx, calls } = canvas();
    paintFrame(graph, ctx, 2);
    expect(calls.filter((c) => c === "name")).toHaveLength(graph.nodes.length);
    expect(calls.lastIndexOf("point")).toBeLessThan(calls.indexOf("name"));
  });

  it("writes the open note's name and hides a neighbour's that would cover it, not both on top of each other", () => {
    const ns = [{ id: "a", title: "同樣的名字" }, { id: "b", title: "同樣的名字" }] as ContentNode[];
    const es = [{ source_node_id: "a", target_node_id: "b", edge_type: "knowledge_link", status: "active" }] as never[];
    render(<AllCardsGraph nodes={ns} edges={es} tags={tags} selectedNodeId="b" onNodeClick={() => {}} />);
    setSize(580, 450);
    const graph = capture.props.graphData as Fg;
    graph.nodes[0]!.x = 0; graph.nodes[0]!.y = 0; graph.nodes[1]!.x = 1; graph.nodes[1]!.y = 0;
    const { ctx, writes } = canvas();
    paintFrame(graph, ctx, 2);
    expect(writes).toHaveLength(1);
  });
});

describe("past the point cap, 「顯示」 says when only part of the unlinked notes is drawn", () => {
  const note = (id: string) => ({ id, title: id }) as ContentNode;
  const many = (linked: number, loose: number) => ({
    nodes: [...Array.from({ length: linked }, (_, i) => note(`l${i}`)), ...Array.from({ length: loose }, (_, i) => note(`x${i}`))],
    edges: Array.from({ length: linked - 1 }, (_, i) => ({ source_node_id: `l${i}`, target_node_id: `l${i + 1}`, edge_type: "knowledge_link", status: "active" })) as never[],
  });
  const openMenu = (linked: number, loose: number) => {
    render(<AllCardsGraph {...many(linked, loose)} tags={[]} selectedNodeId={null} onNodeClick={() => {}} />);
    setSize(580, 450);
    fireEvent.click(screen.getByRole("button", { name: /Display|顯示/ }));
    return screen.getByRole("menuitemradio").textContent;
  };

  it("part of them drawn: both numbers", () => {
    expect(openMenu(380, 50)).toMatch(/20.*50/);
  });
  it("none of them drawn: says 0", () => {
    expect(openMenu(450, 50)).toMatch(/0.*50/);
  });
  it("an open unlinked note keeps the last place past the cap, and is counted as drawn", () => {
    render(<AllCardsGraph {...many(450, 50)} tags={[]} selectedNodeId="x5" onNodeClick={() => {}} />);
    setSize(580, 450);
    fireEvent.click(screen.getByRole("button", { name: /Display|顯示/ }));
    expect(screen.getByRole("menuitemradio").textContent).toMatch(/1.*50/);
  });
  it("all drawn: the count alone, as before", () => {
    expect(openMenu(10, 50)).toMatch(/^[^0-9]*50[^0-9]*$/);
  });
});

describe("folders on a phone", () => {
  const family = [{ id: "f", title: "Folder" }, { id: "a", title: "A", parent_id: "f" }, { id: "o", title: "Out" }] as ContentNode[];
  const drawn = () => (capture.props.graphData as { nodes: { id: string; inside?: number; fx?: number; x?: number; y?: number }[] }).nodes;
  const tap = (id: string) => act(() => (capture.props.onNodeClick as (n: unknown) => void)(drawn().find((n) => n.id === id)));

  it("starts closed, a tap opens it without moving the rest or reframing, and its note still opens", () => {
    const onNodeClick = vi.fn();
    render(<AllCardsGraph phone nodes={family} edges={edges} tags={tags} selectedNodeId={null} onNodeClick={onNodeClick} />);
    setSize(390, 700);
    expect(drawn().map((n) => n.id)).toEqual(["f", "o"]);
    expect(drawn()[0]!.inside).toBe(1);
    drawn().forEach((n, i) => { n.x = i * 100; n.y = 5; });
    tap("f");
    expect(drawn().map((n) => n.id)).toContain("a");
    expect(drawn().find((n) => n.id === "o")).toMatchObject({ fx: 100, fy: 5 });
    expect(onNodeClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open Folder" }));
    expect(onNodeClick).toHaveBeenCalledWith("f");
    tap("f");
    expect(drawn().map((n) => n.id)).toEqual(["f", "o"]);
  });

  it("opens the folder around the note being looked for", () => {
    render(<AllCardsGraph phone nodes={family} edges={edges} tags={tags} selectedNodeId="a" onNodeClick={() => {}} />);
    setSize(390, 700);
    expect(drawn().map((n) => n.id)).toContain("a");
  });

  it("keeps the legend inside 「Display」, not over the graph", () => {
    const { container } = render(<AllCardsGraph phone nodes={family} edges={edges} tags={tags} selectedNodeId={null} onNodeClick={() => {}} />);
    setSize(390, 700);
    expect(container.querySelector(".all-cards-graph-legend")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Display" }));
    expect(screen.getByText("Coloured point = tag colour")).toBeTruthy();
  });

  const places = () => drawn().map((n) => n.fx);
  const openFolder = () => {
    drawn().forEach((n, i) => { n.x = i * 100; n.y = 5; });
    tap("f");
    expect(places()).toContain(100);
  };

  it("drops the pinned places when the same graph turns into one note's relations, and frames it again", () => {
    const props = { phone: true, nodes: family, edges, tags, onNodeClick: () => {} };
    const { rerender } = render(<AllCardsGraph {...props} selectedNodeId={null} />);
    setSize(390, 700);
    openFolder();
    rerender(<AllCardsGraph {...props} selectedNodeId="f" focus={{ centerId: "f", roles: { a: "child" } }} />);
    // Only the centre is pinned, at the origin.
    expect(drawn().filter((n) => n.fx !== undefined).map((n) => [n.id, n.fx])).toEqual([["f", 0]]);
    drawn().forEach((n) => { n.x = 0; n.y = 0; });
    act(() => (capture.props.onEngineStop as () => void)());
    expect(capture.view.calls.some((c) => c[0] === "centerAt")).toBe(true);
  });

  it("drops the pinned places when the pane's width changes, or the layout stops being a phone's", () => {
    const props = { nodes: family, edges, tags, selectedNodeId: null, onNodeClick: () => {} };
    const { rerender } = render(<AllCardsGraph {...props} phone />);
    setSize(390, 700);
    openFolder();
    setSize(390, 640);
    expect(places()).toContain(100);
    setSize(800, 640);
    expect(places().every((x) => x === undefined)).toBe(true);
    setSize(390, 640);
    expect(places().every((x) => x === undefined)).toBe(true);
    tap("f");
    openFolder();
    rerender(<AllCardsGraph {...props} />);
    expect(places().every((x) => x === undefined)).toBe(true);
  });

  it("keeps every line when the pane's width changes after the graph library has turned line ends into points", () => {
    const linked = [{ source_node_id: "a", target_node_id: "o", edge_type: "knowledge_link", status: "active" }] as never[];
    render(<AllCardsGraph phone nodes={family} edges={linked} tags={tags} selectedNodeId={null} onNodeClick={() => {}} />);
    setSize(390, 700);
    openFolder();
    const links = () => (capture.props.graphData as { links: { source: unknown; target: unknown }[] }).links;
    const before = links().length;
    expect(before).toBeGreaterThan(0);
    // The real library swaps each line's two ids for the point objects themselves.
    const byId = new Map(drawn().map((n) => [n.id, n]));
    for (const l of links()) { l.source = byId.get(l.source as string); l.target = byId.get(l.target as string); }
    setSize(844, 390);
    expect(links()).toHaveLength(before);
  });

  it("writes no name over a closed folder's count", () => {
    const near = [...family, { id: "w", title: "A rather long neighbouring name" }] as ContentNode[];
    render(<AllCardsGraph phone nodes={near} edges={edges} tags={tags} selectedNodeId="w" onNodeClick={() => {}} />);
    setSize(390, 700);
    const points = drawn() as unknown as { id: string; x: number; y: number }[];
    const folder = points.find((n) => n.id === "f")!;
    for (const n of points) { n.x = 500 + points.indexOf(n) * 500; n.y = 500; }
    folder.x = 0; folder.y = 0;
    // The neighbour's name starts just above the folder's circle.
    Object.assign(points.find((n) => n.id === "w")!, { x: 0, y: -18 });
    const written: string[] = [];
    const ctx = {
      font: "", textAlign: "", textBaseline: "", fillStyle: "", strokeStyle: "", lineWidth: 0, globalAlpha: 1,
      measureText: (text: string) => ({ width: text.length * 6 }),
      strokeText() {}, fillText: (text: string) => written.push(text),
    } as unknown as CanvasRenderingContext2D;
    (capture.props.onRenderFramePost as (c: CanvasRenderingContext2D, s: number) => void)(ctx, 1);
    expect(written).toContain("Folder");
    expect(written.some((t) => t.startsWith("A rather"))).toBe(false);
  });

  it("counts a closed folder as one point when saying how many unlinked notes fit", () => {
    const big = [{ id: "f", title: "Folder" }, ...Array.from({ length: 420 }, (_, i) => ({ id: `k${i}`, title: `k${i}`, parent_id: "f" })),
      { id: "x", title: "x" }, { id: "y", title: "y" }, { id: "z", title: "z" }] as ContentNode[];
    render(<AllCardsGraph phone nodes={big} edges={edges} tags={tags} selectedNodeId={null} onNodeClick={() => {}} />);
    setSize(390, 700);
    fireEvent.click(screen.getByRole("button", { name: "Display" }));
    const item = () => screen.getByRole("menuitemradio");
    fireEvent.click(item()); // hide the unlinked notes
    expect(item().textContent).toMatch(/^[^0-9]*3[^0-9]*$/);
  });

  it("colours tag lines apart from the folder lines, on the graph and in the legend", () => {
    // Each theme colour reads as its own name.
    vi.spyOn(window, "getComputedStyle").mockReturnValue({ getPropertyValue: (v: string) => `var${v}` } as CSSStyleDeclaration);
    const tagged = [{ id: "f", title: "Folder", class_tag_ids: ["t"] }, { id: "a", title: "A", parent_id: "f" }, { id: "t", title: "T", node_type: "class_tag" }] as ContentNode[];
    const tagList = [{ id: "t", name: "T", color: null }] as unknown as Tag[];
    render(<AllCardsGraph phone nodes={tagged} edges={edges} tags={tagList} selectedNodeId="a" onNodeClick={() => {}} />);
    setSize(390, 700);
    const color = capture.props.linkColor as (l: unknown) => string;
    expect(color({ type: "tag", source: "f", target: "t" })).not.toBe(color({ type: "parent", source: "f", target: "a" }));
    fireEvent.click(screen.getByRole("button", { name: "Display" }));
    const swatches = [...document.querySelectorAll<HTMLElement>(".all-cards-graph-legend-swatch")].map((e) => e.style.getPropertyValue("--legend-color"));
    expect(new Set(swatches).size).toBe(swatches.length);
    vi.restoreAllMocks();
  });
});
