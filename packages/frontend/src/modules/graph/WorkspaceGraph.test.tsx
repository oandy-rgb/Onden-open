import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentNode, NodeEdge, Tag } from "../../lib/api";
import { bindAccountStorage } from "../../lib/accountStorage";
import { tasksNoteId } from "../../lib/dayNode";
import { setPhoneLayout, clearPhoneLayout } from "../../test/phoneMedia";
import { workspaceGraphData } from "./graphData";
import { textWidth } from "./graphLayout";
import WorkspaceGraph from "./WorkspaceGraph";

let resize: ResizeObserverCallback;
beforeEach(() => {
  setPhoneLayout(true);
  document.documentElement.setAttribute("data-reduce-motion", "true");
  localStorage.clear();
  bindAccountStorage("u1", "http://server");
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { document.documentElement.removeAttribute("data-reduce-motion"); cleanup(); clearPhoneLayout(); vi.unstubAllGlobals(); });

const size = () => act(() => resize([{ contentRect: { width: 390, height: 600 } }] as ResizeObserverEntry[], {} as ResizeObserver));
const note = (id: string, parent_id?: string, extra: Partial<ContentNode> = {}) => ({ id, title: id, parent_id, ...extra }) as ContentNode;
const link = (source_node_id: string, target_node_id: string) => ({ source_node_id, target_node_id, edge_type: "knowledge_link", status: "active" }) as NodeEdge;
const nodes = [note("課程"), note("甲", "課程"), note("乙", "課程"), note("讀書"), note("丙", "讀書"), note("落單")];
const edges = [link("甲", "丙"), link("甲", "乙")];

const show = (props: Partial<Parameters<typeof WorkspaceGraph>[0]> = {}) => {
  const onNodeClick = vi.fn();
  const view = render(<WorkspaceGraph phone nodes={nodes} edges={edges} tags={[] as Tag[]} selectedNodeId={null} onNodeClick={onNodeClick} {...props} />);
  size();
  return { ...view, onNodeClick };
};
const names = (container: HTMLElement) => [...container.querySelectorAll(".workspace-graph-canvas text")].map((t) => t.textContent);
/** A tap on the picture at the middle of `el` (jsdom lays nothing out: the picture is at 0,0, unzoomed). */
const tap = (container: HTMLElement, el: Element, mouse = false) => {
  const svg = container.querySelector(".workspace-graph-canvas svg")!;
  const at = { clientX: Number(el.getAttribute("cx")), clientY: Number(el.getAttribute("cy")), bubbles: true };
  // jsdom has no PointerEvent; a mouse event of the same name carries the place.
  for (const type of ["pointerdown", "pointerup"]) {
    const event = new MouseEvent(type, at);
    if (mouse) Object.defineProperty(event, "pointerType", { value: "mouse" });
    fireEvent(svg, event);
  }
};

describe("the graph on a phone", () => {
  it("shows a blob per top folder, one for the rest, one line between two groups, and no note names", () => {
    const { container } = show();
    expect(container.querySelectorAll("[data-blob]")).toHaveLength(3);
    expect(names(container)).toEqual(expect.arrayContaining(["課程", "讀書", expect.stringMatching(/^Not in/)]));
    expect(names(container)).not.toContain("甲");
    expect(container.querySelectorAll('[data-line="cross"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-line="folder"]')).toHaveLength(0);
    // Only what something links to is a point: 甲, 乙 and 丙.
    expect([...container.querySelectorAll("[data-dot]")].map((d) => d.getAttribute("data-dot")).sort()).toEqual(["丙", "乙", "甲"].sort());
  });

  /** The two ends of a drawn line. */
  const endsOf = (line: Element) => {
    const [x1, y1, , , x2, y2] = line.getAttribute("d")!.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
    return [[x1, y1], [x2, y2]] as const;
  };
  const circles = (container: HTMLElement, what: string) =>
    [...container.querySelectorAll(what)].map((c) => ["cx", "cy", "r"].map((k) => Number(c.getAttribute(k))));

  it("joins two groups note by note up to eight links, and with one line past that", () => {
    const many = [note("課程"), note("讀書"), ...Array.from({ length: 9 }, (_, i) => [note(`a${i}`, "課程"), note(`b${i}`, "讀書")]).flat()];
    const between = (n: number) => Array.from({ length: n }, (_, i) => link(`a${i}`, `b${i}`));
    const eight = show({ nodes: many, edges: between(8) });
    expect(eight.container.querySelectorAll('[data-line="cross"]')).toHaveLength(8);
    eight.unmount();
    const nine = show({ nodes: many, edges: between(9) });
    expect(nine.container.querySelectorAll('[data-line="cross"]')).toHaveLength(0);
    expect(nine.container.querySelectorAll('[data-line="bundle"]')).toHaveLength(1);
  });

  it("ends the line between two groups at their rims, with some of it always seen", () => {
    const many = [note("課程"), note("讀書"), ...Array.from({ length: 9 }, (_, i) => [note(`a${i}`, "課程"), note(`b${i}`, "讀書")]).flat()];
    const { container } = show({ nodes: many, edges: Array.from({ length: 9 }, (_, i) => link(`a${i}`, `b${i}`)) });
    const [[x1, y1], [x2, y2]] = endsOf(container.querySelector('[data-line="bundle"]')!);
    const inBlobs = ([x, y]: readonly [number, number]) => Math.min(...circles(container, "[data-blob]").map(([cx, cy, r]) => Math.abs(Math.hypot(x - cx, y - cy) - r)));
    expect(inBlobs([x1, y1])).toBeLessThan(14.5);
    expect(inBlobs([x2, y2])).toBeLessThan(14.5);
    expect(Math.hypot(x2 - x1, y2 - y1)).toBeGreaterThan(27);
  });

  it("draws the lines of a folder's own note from its dot, though its group has the same id", () => {
    // Lines end where the points are: with motion reduced they are at their homes from the start.
    const { container } = show({ edges: [link("甲", "課程"), link("乙", "課程"), link("甲", "丙")] });
    fireEvent.click(screen.getByRole("button", { name: "Display" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Folder lines/ }));
    const dots = circles(container, "circle[data-dot]");
    const offDot = ([x, y]: readonly [number, number]) => Math.min(...dots.map(([cx, cy]) => Math.hypot(x - cx, y - cy)));
    for (const kind of ["link", "folder"]) {
      const lines = [...container.querySelectorAll(`[data-line="${kind}"]`)];
      expect(lines.length).toBeGreaterThan(1);
      for (const line of lines) for (const end of endsOf(line)) expect(offDot(end)).toBeLessThan(0.01);
    }
  });

  it("lights a group's lines on the first tap, goes in on the second, and Back returns", () => {
    const { container } = show();
    tap(container, container.querySelector('[data-blob="課程"]')!);
    expect(container.querySelectorAll('[data-line="cross"].is-lit')).toHaveLength(1);
    tap(container, container.querySelector('[data-blob="課程"]')!);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("課程");
    expect(names(container)).toEqual(expect.arrayContaining(["甲", "乙", "讀書", "1"]));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Graph");
  });

  it("lights a note on the first tap and opens it on the second", () => {
    const { container, onNodeClick } = show();
    fireEvent.click(screen.getByRole("button", { name: /Folder 課程/ }));
    const dot = () => container.querySelector('[data-dot="甲"]')!;
    tap(container, dot());
    expect(screen.getByText("甲, 2 links", { selector: "span" })).toBeTruthy();
    expect(onNodeClick).not.toHaveBeenCalled();
    tap(container, dot());
    expect(onNodeClick).toHaveBeenCalledWith("甲");
  });

  it("lists, inside a folder, that folder's notes nothing links to", () => {
    show({ nodes: [...nodes, note("丁", "讀書")] });
    fireEvent.click(screen.getByRole("button", { name: /Folder 讀書/ }));
    fireEvent.click(screen.getByRole("button", { name: "Notes nobody links to (2)" }));
    expect(screen.getByRole("button", { name: "丁" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "落單" })).toBeNull();
  });

  it("draws a folder nothing links into as a small disc with its name, and still goes in", () => {
    const { container } = show({ edges: [] });
    const blob = container.querySelector('[data-blob="課程"]')!;
    expect(Number(blob.getAttribute("r"))).toBeLessThan(8);
    expect(container.querySelectorAll("[data-dot]")).toHaveLength(0);
    tap(container, blob);
    tap(container, container.querySelector('[data-blob="課程"]')!);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("課程");
  });

  it("writes a long folder name on two lines, all of it", () => {
    const title = "大三上的各種課程（試用）";
    const { container } = show({ nodes: [note("f", undefined, { title }), note("甲", "f"), note("乙", "f")], edges: [link("甲", "乙")] });
    const lines = [...container.querySelectorAll(".workspace-graph-name.is-folder tspan")].map((t) => t.textContent);
    expect(lines).toHaveLength(2);
    expect(lines.join("")).toBe(title);
  });

  it("starts no line of a wrapped folder name with punctuation, nor leaves one letter alone", () => {
    for (const title of ["課程筆記（試用）", "大三上的課程筆記。", "課程筆記整理好了"]) {
      const { container, unmount } = show({ nodes: [note("f", undefined, { title }), note("甲", "f"), note("乙", "f")], edges: [link("甲", "乙")] });
      const lines = [...container.querySelectorAll(".workspace-graph-name.is-folder tspan")].map((t) => t.textContent!);
      expect(lines, title).toHaveLength(2);
      expect(lines.join(""), title).toBe(title);
      expect(lines[1], title).not.toMatch(/^[）」』】》〉，。、！？：；]/);
      expect([...lines[1]].length, title).toBeGreaterThan(1);
      unmount();
    }
  });

  it("lists the notes straight away in a folder nothing in which is linked", () => {
    const { container, onNodeClick } = show({ edges: [] });
    tap(container, container.querySelector('[data-blob="課程"]')!);
    tap(container, container.querySelector('[data-blob="課程"]')!);
    expect(container.querySelector(".workspace-graph-canvas svg")).toBeNull();
    expect(screen.queryByRole("button", { name: /nobody links/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "甲" }));
    expect(onNodeClick).toHaveBeenCalledWith("甲");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(container.querySelector('[data-blob="課程"]')).toBeTruthy();
  });

  it("lists the notes nothing links to by top folder", () => {
    const { onNodeClick } = show();
    fireEvent.click(screen.getByRole("button", { name: "Notes nobody links to (3)" }));
    // 課程 has 課程 itself unlinked, 讀書 has 讀書, and 落單 is in no folder.
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent).sort()).toEqual(["Not in a folder", "課程", "讀書"].sort());
    fireEvent.click(screen.getByRole("button", { name: "落單" }));
    expect(onNodeClick).toHaveBeenCalledWith("落單");
  });

  it("has no row for unlinked notes when every note is linked", () => {
    show({ nodes: nodes.slice(0, 2), edges: [link("甲", "課程")] });
    expect(screen.queryByRole("button", { name: /nobody links/ })).toBeNull();
  });

  it("draws folder lines only when asked", () => {
    const { container } = show({ edges: [link("甲", "課程"), link("甲", "丙")] });
    fireEvent.click(screen.getByRole("button", { name: "Display" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Folder lines/ }));
    expect(container.querySelectorAll('[data-line="folder"]').length).toBeGreaterThan(0);
  });

  it("writes no name of a group's notes past the side of the screen", () => {
    // Past the names with a place of their own, the rest are written where there is room, up to the screen's edge.
    const many = [note("課程"), ...Array.from({ length: 100 }, (_, i) => note(`n${i}`, "課程", { title: `筆記${i}` }))];
    const chain = many.slice(2).map((n, i) => link(n.id, many[i + 1].id));
    const { container } = show({ nodes: many, edges: chain });
    fireEvent.click(screen.getByRole("button", { name: /Folder 課程/ }));
    const written = [...container.querySelectorAll<SVGTextElement>("[data-name]")];
    expect(written.length).toBeGreaterThan(0);
    for (const text of written) {
      const half = textWidth(text.textContent!, 14) / 2;
      expect(Number(text.getAttribute("x")) - half, text.textContent!).toBeGreaterThanOrEqual(0);
      expect(Number(text.getAttribute("x")) + half, text.textContent!).toBeLessThanOrEqual(390);
    }
  });

  it("draws the circles of a large workspace first, and its points once their places are worked out", async () => {
    const many = [note("課程"), note("讀書"), ...Array.from({ length: 200 }, (_, i) => [note(`a${i}`, "課程"), note(`b${i}`, "讀書")]).flat()];
    const links = Array.from({ length: 200 }, (_, i) => link(`a${i}`, `b${(i + 1) % 200}`));
    const places = (c: HTMLElement) => [...c.querySelectorAll("[data-blob]")].map((b) => ["cx", "cy", "r"].map((k) => b.getAttribute(k)));
    const { container } = show({ nodes: many, edges: links });
    const circles = places(container);
    expect(circles).toHaveLength(2);
    expect(container.querySelectorAll("[data-dot]")).toHaveLength(0);
    await waitFor(() => expect(container.querySelectorAll("[data-dot]")).toHaveLength(400), { timeout: 20000 });
    expect(places(container)).toEqual(circles);
  }, 30000);

  it("keeps everything where it was on a second visit", () => {
    const places = (c: HTMLElement) => [...c.querySelectorAll("[data-blob]")].map((b) => [b.getAttribute("data-blob"), Math.round(Number(b.getAttribute("cx"))), Math.round(Number(b.getAttribute("cy")))]);
    const first = show();
    const before = places(first.container);
    first.unmount();
    const second = show({ nodes: [...nodes, note("丁", "讀書")] });
    // 讀書 grew; it may give way to the screen's edge, the others do not move at all.
    const others = (list: ReturnType<typeof places>) => list.filter(([id]) => id !== "讀書");
    expect(others(places(second.container))).toEqual(others(before));
  });
});

describe("dragging", () => {
  /** A finger from `from` to `to` (jsdom: the picture is at 0,0, unzoomed). */
  const drag = (container: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }, up = true) => {
    const svg = container.querySelector(".workspace-graph-canvas svg")!;
    const send = (type: string, p: { x: number; y: number }) => fireEvent(svg, new MouseEvent(type, { clientX: p.x, clientY: p.y, bubbles: true }));
    send("pointerdown", from);
    send("pointermove", to);
    if (up) send("pointerup", to);
  };
  const place = (el: Element) => ({ x: Number(el.getAttribute("cx")), y: Number(el.getAttribute("cy")) });

  it("takes a point along, names it, puts it back on letting go, and is not a tap", () => {
    const { container, onNodeClick } = show();
    fireEvent.click(screen.getByRole("button", { name: /Folder 課程/ }));
    const dot = () => container.querySelector('[data-dot="甲"]')!;
    const home = place(dot());
    const to = { x: home.x + 60, y: home.y + 40 };
    drag(container, home, to, false);
    expect(place(dot())).toEqual(to);
    expect(names(container)).toContain("甲");
    fireEvent(container.querySelector(".workspace-graph-canvas svg")!, new MouseEvent("pointerup", { clientX: to.x, clientY: to.y, bubbles: true }));
    expect(place(dot())).toEqual(home);
    expect(onNodeClick).not.toHaveBeenCalled();
    expect(screen.queryByText("甲, 2 links", { selector: "span" })).toBeNull();
  });

  it("draws every link of a dragged point, out of the thick line too, and draws it and its name last", () => {
    const many = [note("課程"), note("讀書"), ...Array.from({ length: 9 }, (_, i) => [note(`a${i}`, "課程"), note(`b${i}`, "讀書")]).flat()];
    const { container } = show({ nodes: many, edges: [...Array.from({ length: 9 }, (_, i) => link(`a${i}`, `b${i}`)), link("a0", "b1")] });
    expect(container.querySelectorAll('[data-line="pulled"]')).toHaveLength(0);
    const dot = () => container.querySelector('[data-dot="a0"]')!;
    const from = place(dot());
    drag(container, from, { x: from.x + 40, y: from.y + 40 }, false);
    // a0–b0 and a0–b1 are its own; a1–b1 is what pulls a1 after b1.
    expect(container.querySelectorAll('[data-line="pulled"].is-lit')).toHaveLength(2);
    expect(container.querySelectorAll('[data-line="pulled"]')).toHaveLength(3);
    const order = [...container.querySelectorAll("[data-dot], [data-name], .workspace-graph-name.is-folder")];
    expect(order.slice(-2)).toEqual([dot(), container.querySelector('[data-name="a0"]')]);
    fireEvent(container.querySelector(".workspace-graph-canvas svg")!, new MouseEvent("pointerup", { bubbles: true }));
    expect(container.querySelectorAll('[data-line="pulled"]')).toHaveLength(0);
    expect(place(dot())).toEqual(from);
  });

  it("keeps hold when the notes are sent again, and leaves nothing off its place", () => {
    const { container, rerender, onNodeClick } = show();
    fireEvent.click(screen.getByRole("button", { name: /Folder 課程/ }));
    const dot = () => container.querySelector('[data-dot="甲"]')!;
    const home = place(dot());
    const to = { x: home.x + 60, y: home.y + 40 };
    drag(container, home, to, false);
    const again = () => rerender(<WorkspaceGraph phone nodes={[...nodes]} edges={[...edges]} tags={[]} selectedNodeId={null} onNodeClick={onNodeClick} />);
    again();
    expect(place(dot())).toEqual(to);
    const svg = container.querySelector(".workspace-graph-canvas svg")!;
    fireEvent(svg, new MouseEvent("pointermove", { clientX: to.x + 5, clientY: to.y, bubbles: true }));
    expect(place(dot())).toEqual({ x: to.x + 5, y: to.y });
    fireEvent(svg, new MouseEvent("pointerup", { bubbles: true }));
    expect(place(dot())).toEqual(home);
  });

  it("lights the point, not its folder, when a folder's own note is taken on the whole page", () => {
    const { container } = show({ edges: [link("甲", "課程"), link("甲", "丙")] });
    const dot = container.querySelector('[data-dot="課程"]')!;
    const from = place(dot);
    drag(container, from, { x: from.x + 30, y: from.y + 30 }, false);
    expect(container.querySelector('[data-blob="課程"]')!.getAttribute("class")).not.toContain("is-lit");
    expect(container.querySelector('[data-dot="課程"]')!.getAttribute("class")).toContain("is-lit");
  });

  it("is still a tap when the finger barely moves", () => {
    const { container } = show();
    fireEvent.click(screen.getByRole("button", { name: /Folder 課程/ }));
    const home = place(container.querySelector('[data-dot="甲"]')!);
    drag(container, home, { x: home.x + 2, y: home.y + 2 });
    expect(screen.getByText("甲, 2 links", { selector: "span" })).toBeTruthy();
  });

  it("takes a group with its points by the group's empty part, and does not go in", () => {
    const { container } = show();
    const blob = () => container.querySelector('[data-blob="課程"]')!;
    const dot = () => container.querySelector('[data-dot="甲"]')!;
    const [from, point] = [place(blob()), place(dot())];
    // Far enough from every point that it is the group that is taken.
    const at = { x: from.x, y: from.y - Number(blob().getAttribute("r")) + 1 };
    drag(container, at, { x: at.x + 30, y: at.y + 20 }, false);
    expect(place(blob())).toEqual({ x: from.x + 30, y: from.y + 20 });
    expect(place(dot())).toEqual({ x: point.x + 30, y: point.y + 20 });
    fireEvent(container.querySelector(".workspace-graph-canvas svg")!, new MouseEvent("pointerup", { bubbles: true }));
    expect(place(blob())).toEqual(from);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Graph");
  });

  it("moves the picture, not the group, once zoomed in", () => {
    const { container } = show();
    const svg = container.querySelector(".workspace-graph-canvas svg")!;
    const wheel = new MouseEvent("wheel", { clientX: 195, clientY: 300, bubbles: true, cancelable: true });
    Object.defineProperty(wheel, "deltaY", { value: -600 });
    fireEvent(svg, wheel);
    const blob = container.querySelector('[data-blob="課程"]')!;
    const home = place(blob);
    const view = () => container.querySelector(".workspace-graph-canvas svg > g")!.getAttribute("transform");
    const [z, x, y] = [Number(view()!.match(/scale\(([\d.]+)/)![1]), ...view()!.match(/translate\((\S+) (\S+)\)/)!.slice(1).map(Number)];
    const at = { x: x + home.x * z, y: y + (home.y - Number(blob.getAttribute("r")) + 1) * z };
    const before = view();
    drag(container, at, { x: at.x + 30, y: at.y + 20 }, false);
    expect(view()).not.toBe(before);
    expect(place(blob)).toEqual(home);
  });
});

describe("the graph on a computer", () => {
  const desktop = () => {
    clearPhoneLayout();
    return show({ phone: false });
  };

  it("goes into a group on one click, and Escape comes back", () => {
    const { container } = desktop();
    tap(container, container.querySelector('[data-blob="課程"]')!, true);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("課程");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Graph");
  });

  it("goes into a group when the click lands on one of its notes", () => {
    const { container, onNodeClick } = desktop();
    tap(container, container.querySelector('[data-dot="甲"]')!, true);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("課程");
    expect(onNodeClick).not.toHaveBeenCalled();
  });

  it("lights a group's lines while the mouse or the keyboard rests on it", () => {
    const { container } = desktop();
    fireEvent.focus(screen.getByRole("button", { name: /Folder 課程/ }));
    expect(container.querySelectorAll('[data-line="cross"].is-lit')).toHaveLength(1);
  });

  it("keeps the unlinked notes in a column that starts closed", () => {
    desktop();
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Notes nobody links to (3)" }));
    expect(screen.getByRole("complementary")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Graph" })).toBeTruthy();
  });

  it("writes the name once when a group's only point is the folder's own note", () => {
    clearPhoneLayout();
    render(<WorkspaceGraph nodes={[note("課程"), note("甲", "課程"), note("讀書"), note("乙", "讀書")]} edges={[link("課程", "讀書")]} tags={[]} selectedNodeId={null} onNodeClick={() => {}} />);
    act(() => resize([{ contentRect: { width: 1100, height: 700 } }] as ResizeObserverEntry[], {} as ResizeObserver));
    expect(names(document.body).filter((n) => n === "課程")).toHaveLength(1);
  });

  it("writes a few names on the whole page when there is room, and none on a narrow pane", () => {
    clearPhoneLayout();
    render(<WorkspaceGraph nodes={nodes} edges={edges} tags={[]} selectedNodeId={null} onNodeClick={() => {}} />);
    act(() => resize([{ contentRect: { width: 1100, height: 700 } }] as ResizeObserverEntry[], {} as ResizeObserver));
    expect(document.querySelectorAll(".workspace-graph-canvas [data-name]").length).toBeGreaterThan(0);
    // Named or not, each is drawn once: a second one would stay behind when the first is dragged.
    const drawn = [...document.querySelectorAll(".workspace-graph-canvas [data-dot]")].map((d) => d.getAttribute("data-dot"));
    expect([...drawn].sort()).toEqual([...new Set(drawn)].sort());
  });
});

describe("「只看標籤」 and pages", () => {
  const tagged = [...nodes.map((n) => n.id === "甲" ? { ...n, class_tag_ids: ["t"] } : n), note("t", undefined, { node_type: "class_tag" })] as ContentNode[];
  const tags = [{ id: "t", name: "t", color: null }] as unknown as Tag[];

  it("draws no line to a note the filter hides", () => {
    const { container } = show({ nodes: tagged, tags });
    fireEvent.click(screen.getByRole("button", { name: "Display" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "#t" }));
    expect(container.querySelectorAll('[data-line="bundle"]')).toHaveLength(0);
    // 甲, the one note the tag is on; 乙 and 丙 are hidden.
    expect(container.querySelectorAll("[data-dot]")).toHaveLength(1);
  });
});

describe("what the graph is about", () => {
  it("leaves out the app's own 「任務」 note by its id, and draws a person's note of the same name", () => {
    const own = { space_id: "s1" };
    const data = workspaceGraphData([
      note(tasksNoteId("s1"), undefined, { title: "任務", ...own }),
      note(tasksNoteId("me"), undefined, { title: "任務" }),
      note("mine", undefined, { title: "任務", ...own }),
    ], [], [], "me");
    expect(data.notes.map((n) => n.id)).toEqual(["mine"]);
  });

  it("counts two notes as linked once, however many ways", () => {
    const data = workspaceGraphData([note("a"), note("b")], [link("a", "b"), link("b", "a")], [], null);
    expect(data.links).toHaveLength(1);
  });
});
