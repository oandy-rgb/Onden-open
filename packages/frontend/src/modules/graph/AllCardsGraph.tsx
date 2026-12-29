import { useRef, useEffect, useCallback, useMemo, useState, type CSSProperties } from "react";
import { Menu, MenuItem, MenuLabel, Pressable, usePopover } from "../../components/ui";
import ForceGraph2D, {
  type ForceGraphMethods,
  type NodeObject as FGNodeObject,
  type LinkObject as FGLinkObject,
} from "react-force-graph-2d";
import type { ContentNode, NodeEdge, Tag } from "../../lib/api";
import { capGraphNodes, GRAPH_NODE_CAP } from "./graphCap";
import { ellipsize } from "@onden/markdown";
import { Maximize2, SlidersHorizontal } from "lucide-react";
import { t } from "../../lib/i18n";
import "./AllCardsGraph.css";
import { TAG_LINK_KIND, useEdgeKinds } from "../../lib/edgeKinds";
import type { GraphRole } from "../../lib/noteNeighborhood";
import { gravityForce, linkTuning, pinFocusNodes, ringForce, roleForce, ROLE_DISTANCE } from "./graphRoleForce";
import { fitView, FIT_MAX_ZOOM } from "./graphFit";
import { displayTitle } from "../../lib/noteLabel";
import { observeSize } from "../../lib/observeSize";
import { observeRootAttributes } from "../../lib/documentAccess";
import { onWindow } from "../../lib/globalEvents";
import { GRAPH_SHOW_DEFAULT, graphLines, graphView, lineCounts, type GraphShow } from "./graphVisibility";
import { createLabelPlacer, neighbourhoodOf, nodeRadius, showsLabel, tapStep } from "./graphInteraction";
import { isTag } from "@onden/markdown/contract";
import { nodeIndexOf } from "../../lib/nodeIndex";
import { foldFolders, keepPlaces, type Places } from "./graphFolders";

/** More sub-notes than this fold into one 「子筆記 N」 point until it is clicked. */
export const CHILD_GROUP_THRESHOLD = 8;
/** The folded sub-notes' point; its node id (never a real note id). */
export const CHILD_GROUP_ID = "__children__";

/** `folder`: a note with sub-notes (phone); `inside` is the note count while it is closed. */
type GraphNodeData = { label?: string; fill?: string; group?: boolean; tag?: boolean; lines?: number; rank?: number; folder?: boolean; inside?: number };
type GraphLinkData = { type?: string };
type GraphNode = FGNodeObject<GraphNodeData>;
type GraphLink = FGLinkObject<GraphNodeData, GraphLinkData>;

/** Radius of a point as drawn: by its lines (the folded sub-notes' point is larger, and a closed folder has room for its count), a little more when selected. */
const pointRadius = (node: GraphNode, selected: boolean) =>
  node.group ? 10 : Math.max(node.inside ? 11 : 0, nodeRadius(node.lines ?? 0)) + (selected ? 2 : 0);

/** The outline of a point: a note is a disc, a tag a diamond a little larger than the disc of the same radius. */
function tracePoint(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, tag: boolean) {
  if (tag) {
    const d = r * 1.3;
    ctx.moveTo(x, y - d); ctx.lineTo(x + d, y); ctx.lineTo(x, y + d); ctx.lineTo(x - d, y); ctx.closePath();
  } else ctx.arc(x, y, r, 0, 2 * Math.PI);
}

/** Whether the line has the point `id` at one end (react-force-graph swaps the ids for the node objects once running). */
const touches = (link: GraphLink, id: string) =>
  [link.source, link.target].some((end) => (typeof end === "object" && end !== null ? (end as { id?: unknown }).id : end) === id);

const nameOf = (node: GraphNode) => ellipsize(`${node.tag ? "#" : ""}${displayTitle(node.label ?? "")}`, 24);
/** The name's rectangle (centre x, top y) in graph units at `scale`, with the canvas font set for drawing it. */
const nameRect = (node: GraphNode, ctx: CanvasRenderingContext2D, scale: number, selected: boolean) => {
  const px = 11 / scale;
  ctx.font = `${px}px sans-serif`;
  const text = nameOf(node);
  return { text, px, rect: { x: node.x ?? 0, y: (node.y ?? 0) + pointRadius(node, selected) + 2 / scale, w: ctx.measureText(text).width + 4 / scale, h: px * 1.2 } };
};

type Props = {
  nodes: ContentNode[];
  edges: NodeEdge[];
  tags?: Tag[];
  selectedNodeId: string | null;
  onNodeClick: (id: string) => void;
  /** Draw each link's direction (the info panel's small graph); the whole-workspace graph stays plain. */
  arrows?: boolean;
  /** Centre the layout on one note (the graph page's 「完整關係」): it is pinned at the origin, its
   *  parent above, notes linking to it on the left, notes it links to on the right, sub-notes below. */
  focus?: { centerId: string; roles: Record<string, GraphRole> };
  /** The window is in its phone layout: folders fold, the legend moves into 「顯示」. */
  phone?: boolean;
};

// Roles ranked low→high for visual border weighting

export default function AllCardsGraph({ nodes, edges, tags = [], selectedNodeId, onNodeClick, arrows = false, focus, phone = false }: Props) {
  const fgRef = useRef<ForceGraphMethods | undefined>(undefined);
  const containerRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(1);

  // Edge type manifest drives link colour + legend (lib/edgeKinds): plugin-
  // registered types light up automatically without touching this file.
  const edgeKinds = useEdgeKinds();

  const [size, setSize] = useState({ width: 0, height: 0 });
  const [displayOpen, setDisplayOpen] = useState(false);
  const [colors, setColors] = useState({ ink: "", muted: "", line: "", surface: "", accent: "", faint: "", info: "" });
  // Derived kinds (the tag line) name a theme colour; canvas needs the resolved value.
  const [varColors, setVarColors] = useState<Record<string, string>>({});
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    return observeSize(el, ([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      const height = Math.floor(entry.contentRect.height);
      setSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
    });
  }, []);
  useEffect(() => {
    const update = () => {
      if (!containerRef.current) return;
      const css = getComputedStyle(containerRef.current);
      setColors({
        ink: css.getPropertyValue("--ac-ink").trim(),
        muted: css.getPropertyValue("--ac-muted").trim(),
        line: css.getPropertyValue("--ac-line").trim(),
        surface: css.getPropertyValue("--ac-bg").trim(),
        accent: css.getPropertyValue("--ac-accent").trim(),
        faint: css.getPropertyValue("--ac-faint").trim(),
        info: css.getPropertyValue("--ac-info").trim(),
      });
      setVarColors(Object.fromEntries(edgeKinds.derived.flatMap((spec) =>
        spec.colorVar ? [[spec.kind, css.getPropertyValue(spec.colorVar).trim()]] : [])));
    };
    update();
    return observeRootAttributes(["data-theme", "class", "style"], update);
  }, [edgeKinds]);

  // Tag lookup by id → color
  const tagMap = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  // Fill comes from the first class tag that has a colour; a note without one is drawn in the muted ink.
  const nodeStyle = useCallback((n: ContentNode): { fill?: string } => {
    for (const id of n.class_tag_ids ?? []) {
      const color = tagMap.get(id)?.color;
      if (color) return { fill: color };
    }
    return {};
  }, [tagMap]);

  // What is drawn (graphVisibility.ts): only notes and tags that have a line, unless 「顯示」 brings the rest back.
  // LOD/cap: react-force-graph simulates every node + link each tick, so an
  // uncapped full-instance graph freezes the main thread at scale. Cap the
  // visible nodes (always keeping the selected one) and only draw edges whose
  // both endpoints survived — a dangling edge to a dropped node would crash the
  // force engine. The "showing N of M" notice keeps the truncation honest.
  const [show, setShow] = useState<GraphShow>(GRAPH_SHOW_DEFAULT);
  const baseView = useMemo(
    () => graphView(nodes, edges, tags, show, { keepId: focus?.centerId, all: !!focus }),
    [nodes, edges, tags, show, focus],
  );
  // The note open in the app is drawn even with no line (highlighted), but only then: selecting another drawn note
  // must not rebuild the graph and restart the layout.
  const keepSelectedId = !focus && selectedNodeId && !nodeIndexOf(baseView.nodes).has(selectedNodeId) ? selectedNodeId : null;
  const keptView = useMemo(
    () => keepSelectedId ? graphView(nodes, edges, tags, show, { keepId: keepSelectedId }) : null,
    [keepSelectedId, nodes, edges, tags, show],
  );
  const view = keptView ?? baseView;
  const visibleNodes = view.nodes;
  // Many sub-notes are one point until it is clicked; the click is remembered
  // for this centre only.
  const [openedGroupFor, setOpenedGroupFor] = useState<string | null>(null);
  const roles = focus?.roles;
  const childIds = useMemo(
    () => roles ? visibleNodes.filter((n) => roles[n.id] === "child").map((n) => n.id) : [],
    [roles, visibleNodes],
  );
  const folded = !!focus && childIds.length > CHILD_GROUP_THRESHOLD && openedGroupFor !== focus.centerId;
  const foldedIds = useMemo(() => new Set(folded ? childIds : []), [folded, childIds]);
  // On a phone, folders are one point until tapped (graphFolders.ts). `pinned` is where every point was when
  // the person last opened or closed one, so that the picture stays as it was. It holds only while folders fold
  // in a pane of the same width: otherwise the graph is laid out and framed afresh.
  const folding = phone && !focus;
  const [folderState, setFolderState] = useState<{
    choices: ReadonlyMap<string, boolean>; pinned?: { places: Places; around: string; width: number };
  }>({ choices: new Map() });
  const stale = !!folderState.pinned && (!folding || folderState.pinned.width !== size.width);
  if (stale) setFolderState({ choices: folderState.choices });
  const pinned = stale ? undefined : folderState.pinned;
  const fold = useMemo(
    () => folding ? foldFolders(visibleNodes, graphLines(visibleNodes, edges, tags), folderState.choices, [selectedNodeId]) : null,
    [folding, visibleNodes, edges, tags, folderState.choices, selectedNodeId],
  );
  const unfoldedNodes = fold?.nodes ?? visibleNodes;
  // Selection normally changes only paint. Keep the force-engine objects and
  // viewport when reading another note; only an out-of-cap selection changes
  // graph membership.
  const extraSelectedId = selectedNodeId && !unfoldedNodes.slice(0, GRAPH_NODE_CAP).some(n => n.id === selectedNodeId)
    ? selectedNodeId : null;
  const { shown: cappedAll, total: totalNodes, capped } = useMemo(
    () => capGraphNodes(unfoldedNodes, GRAPH_NODE_CAP, extraSelectedId),
    [unfoldedNodes, extraSelectedId],
  );
  // The unlinked notes come last (graphVisibility), so past the cap they are what is cut. While they are drawn, count
  // the ones that are (the open note may hold the last place); while hidden, how many would fit.
  const isolatedFit = show.isolatedNotes
    ? cappedAll.filter((n) => view.isolatedIds.has(n.id)).length
    : Math.min(view.isolatedNotes, Math.max(0, GRAPH_NODE_CAP - unfoldedNodes.length));
  const cappedNodes = useMemo(() => foldedIds.size ? cappedAll.filter((n) => !foldedIds.has(n.id)) : cappedAll, [cappedAll, foldedIds]);
  const graphData = useMemo(() => {
    const pin = <N extends { id: string }>(n: N) => focus ? pinFocusNodes(n, focus.centerId, focus.roles) : n;
    const drawn = nodeIndexOf(cappedNodes);
    // The graph library rewrites each line's ends into point objects; `fold` is reused across rebuilds, so it gets copies.
    const lines = fold
      ? fold.lines.filter((l) => drawn.has(l.source) && drawn.has(l.target)).map((l) => ({ ...l }))
      : graphLines(cappedNodes, edges, tags);
    const counts = lineCounts(lines);
    // Best-linked first: they are painted (and named) before the rest, so a crowded name goes to the lesser point.
    const ranked = [...cappedNodes].sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0));
    const points = ranked.map((n, rank) => {
      const folder = fold?.folders.get(n.id);
      return pin({
        id: n.id, label: n.title, val: 1, tag: isTag(n), lines: counts.get(n.id) ?? 0, rank, ...nodeStyle(n),
        ...(folder ? { folder: true, inside: folder.open ? undefined : folder.count } : {}),
      });
    });
    return {
      nodes: [
        ...(pinned ? keepPlaces(points, pinned.places, pinned.around) : points),
        ...(folded ? [{ id: CHILD_GROUP_ID, label: t("Sub-notes {n}", { n: childIds.length }), val: 1, group: true }] : []),
      ],
      links: [
        ...(folded && focus ? [{ source: focus.centerId, target: CHILD_GROUP_ID, type: "parent" }] : []),
        ...lines,
      ],
    };
  }, [cappedNodes, edges, tags, nodeStyle, focus, folded, childIds.length, fold, pinned]);

  // Tap once to light a note and its neighbours, again to open it (the same on a
  // phone, where a touch is not a hover). The 「完整關係」 view recentres on one
  // tap instead: that move is cheap to undo.
  const [litId, setLitId] = useState<string | null>(null);
  const lit = useMemo(
    () => litId && nodeIndexOf(graphData.nodes).has(litId) ? { id: litId, ids: neighbourhoodOf(litId, graphData.links) } : null,
    [litId, graphData],
  );
  const toggleFolder = (id: string) => {
    const places = new Map((graphData.nodes as GraphNode[]).flatMap((n) =>
      n.x === undefined || n.y === undefined ? [] : [[String(n.id), { x: n.x, y: n.y }] as const]));
    setLitId(id); // its note opens from the button this shows
    setFolderState((s) => ({ choices: new Map(s.choices).set(id, !fold!.folders.get(id)!.open), pinned: { places, around: id, width: size.width } }));
  };
  const displayMenu = usePopover({ open: displayOpen, onClose: () => setDisplayOpen(false), placement: "bottom-start" });

  // The role pull needs the live simulation, so it is installed through the ref
  // once the graph has mounted and again whenever the data or the roles change.
  const ready = size.width > 0 && size.height > 0;
  useEffect(() => {
    const fg = fgRef.current;
    if (!ready || !fg) return;
    // Links would otherwise pull every neighbour in to the default 30 units; tag lines are longer and weaker.
    const link = fg.d3Force("link") as { distance?: (f: unknown) => unknown; strength?: (f: unknown) => unknown } | undefined;
    const tuning = linkTuning(graphData.links, focus ? ROLE_DISTANCE * 0.8 : undefined);
    link?.distance?.(tuning.distance);
    link?.strength?.(tuning.strength);
    if (!focus) {
      // Separate groups are kept near each other, and notes with no line go on a ring around them.
      fg.d3Force("gravity", gravityForce() as never);
      const linked = lineCounts(graphData.links);
      const loose = (graphData.nodes as GraphNode[]).filter((n) => !n.tag && !n.group && !linked.get(String(n.id))).map((n) => String(n.id));
      if (loose.length) fg.d3Force("ring", ringForce(loose) as never);
      return () => { fg.d3Force("gravity", null as never); fg.d3Force("ring", null as never); };
    }
    const withGroup = folded ? { ...focus.roles, [CHILD_GROUP_ID]: "child" as const } : focus.roles;
    fg.d3Force("role", roleForce(withGroup) as never);
    fg.d3ReheatSimulation();
    return () => { fg.d3Force("role", null as never); };
  }, [ready, focus, folded, graphData]);

  // Points only: a name written here would be covered by every point painted after it (paintNames).
  const paintNode = useCallback((node: GraphNode, ctx: CanvasRenderingContext2D, globalScale: number) => {
    const isSelected = node.id === selectedNodeId;
    const isLit = !!lit && lit.ids.has(String(node.id));
    const dimmed = !!lit && !isLit;
    const r = pointRadius(node, isSelected);
    const x = node.x ?? 0;
    const y = node.y ?? 0;
    // Canvas 2D colors must be LITERALS — fillStyle/strokeStyle silently
    // ignore CSS var() (invalid value keeps the previous style), so the theme
    // tokens are resolved once in `colors`. A note is a disc, a tag a diamond.
    const fill = isSelected ? colors.accent : node.group ? colors.ink : (node.fill ?? (node.tag ? colors.ink : colors.muted));

    ctx.globalAlpha = dimmed ? 0.15 : 1;
    ctx.beginPath();
    tracePoint(ctx, x, y, r, !!node.tag);
    ctx.fillStyle = fill;
    // The folded sub-notes are a larger, pale disc so they do not pass for a note.
    if (node.group) ctx.globalAlpha = 0.25;
    ctx.fill();
    if (node.inside) {
      // A closed folder: a ring holding the number of notes inside.
      ctx.beginPath();
      tracePoint(ctx, x, y, r - 2.5, false);
      ctx.fillStyle = colors.surface;
      ctx.fill();
      ctx.font = `600 ${r}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = colors.ink;
      ctx.fillText(String(node.inside), x, y);
      ctx.beginPath();
      tracePoint(ctx, x, y, r, false);
    } else if (node.folder) {
      // An open folder keeps a second ring, so it reads as something that closes.
      ctx.lineWidth = 1 / globalScale;
      ctx.strokeStyle = fill;
      ctx.beginPath();
      tracePoint(ctx, x, y, r + 3 / globalScale, false);
      ctx.stroke();
      ctx.beginPath();
      tracePoint(ctx, x, y, r, false);
    }
    if (isLit && lit?.id === node.id) { ctx.lineWidth = 2 / globalScale; ctx.strokeStyle = colors.accent; ctx.stroke(); }
    ctx.globalAlpha = 1;
  }, [selectedNodeId, colors, lit]);

  // Every name, once per frame, after all lines and points so none of them covers it. A name is written only where
  // it covers no earlier one and no closed folder's count: the open note, the lit note and the folded point go
  // first, the rest follow best-linked first (the order of `graphData.nodes`). A dimmed point has no name.
  const paintNames = (ctx: CanvasRenderingContext2D, scale: number) => {
    const named = (graphData.nodes as GraphNode[]).filter((n) => n.label !== undefined && (!lit || lit.ids.has(String(n.id))));
    const first: unknown[] = [lit?.id, selectedNodeId, folded ? CHILD_GROUP_ID : null];
    const order = [
      ...first.flatMap((id) => named.filter((n) => n.id === id)),
      ...named.filter((n) => !first.includes(n.id) && showsLabel(n.rank ?? 0, scale, !!lit)),
    ];
    const placer = createLabelPlacer();
    for (const n of named) {
      if (!n.inside) continue;
      const r = pointRadius(n, n.id === selectedNodeId);
      placer.block({ x: n.x ?? 0, y: (n.y ?? 0) - r, w: 2 * r, h: 2 * r });
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineWidth = 3 / scale;
    ctx.strokeStyle = colors.surface;
    ctx.fillStyle = colors.ink;
    for (const node of order) {
      const { text, rect } = nameRect(node, ctx, scale, node.id === selectedNodeId);
      if (!placer.tryPlace(rect)) continue;
      // Halo behind the label so it stays legible over lines and points.
      ctx.strokeText(text, rect.x, rect.y);
      ctx.fillText(text, rect.x, rect.y);
    }
  };

  // The tap target is the drawn size (the library's default is a fixed small disc), and at least a fingertip on a phone.
  const paintPointerArea = useCallback((node: GraphNode, color: string, ctx: CanvasRenderingContext2D, globalScale: number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    tracePoint(ctx, node.x ?? 0, node.y ?? 0, Math.max(pointRadius(node, node.id === selectedNodeId), 12 / globalScale), !!node.tag);
    ctx.fill();
  }, [selectedNodeId]);

  // Frame every point (graphFit.ts) once the layout starts, and again when it settles. Both run per graph
  // rebuild (a rebuild restarts the layout), so a person's own zoom afterwards is left alone.
  const fitGraph = useCallback(() => {
    const fg = fgRef.current;
    if (!fg) return;
    // The engine moves these very objects, so their x/y are the layout as it is now.
    const placed = (graphData.nodes as GraphNode[]).filter((n) => n.x !== undefined && n.y !== undefined);
    const view = fitView(placed.map((n) => ({ x: n.x!, y: n.y!, r: pointRadius(n, false) })), size);
    if (!view) return;
    fg.zoom(Math.min(view.zoom, FIT_MAX_ZOOM), 300);
    fg.centerAt(view.centerX, view.centerY, 300);
  }, [size, graphData]);
  const settledFit = useRef(false);
  // Opening or closing a folder keeps the person's view: no new framing.
  const keepsView = !!pinned;
  useEffect(() => { settledFit.current = keepsView; }, [graphData, keepsView]);
  const fitWhenSettled = useCallback(() => {
    if (settledFit.current) return;
    settledFit.current = true;
    fitGraph();
  }, [fitGraph]);
  useEffect(() => {
    if (!ready || keepsView) return;
    const timer = setTimeout(fitGraph, 300);
    return () => clearTimeout(timer);
    // Only a rebuilt graph re-frames; a new fitGraph (the pane's size changed) must not undo a person's zoom.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, graphData]);

  // Middle-mouse-button pan
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    function onDown(e: MouseEvent) {
      if (e.button !== 1) return;
      e.preventDefault();
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
    }

    function onMove(e: MouseEvent) {
      if (!dragging) return;
      const fg = fgRef.current;
      if (!fg) return;
      const rect = el!.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const center = fg.screen2GraphCoords(cx, cy);
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      fg.centerAt(center.x - dx / zoomRef.current, center.y - dy / zoomRef.current, 0);
    }

    function onUp(e: MouseEvent) {
      if (e.button !== 1) return;
      dragging = false;
    }

    el.addEventListener("mousedown", onDown);
    const stopMove = onWindow("mousemove", onMove);
    const stopUp = onWindow("mouseup", onUp);
    return () => {
      el.removeEventListener("mousedown", onDown);
      stopMove();
      stopUp();
    };
  }, []);

  // Legend: types that actually appear in the current edge set, deduped and
  // looked up from the manifest. Planned-but-not-yet-emitted types are hidden
  // so the legend reflects what's on screen, not the substrate catalogue.
  const visibleTypes = useMemo(() => {
    const seen = new Set<string>();
    for (const l of graphData.links) if (l.type) seen.add(l.type);
    return [...edgeKinds.specs, ...edgeKinds.derived].filter((m) => seen.has(m.kind));
  }, [edgeKinds, graphData]);

  // On a phone, links between notes stand out in the accent and the folder (sub-note) lines stay faint; a tag
  // line takes its own hue, since its usual colour is that same faint ink.
  const lineColor = (type: string) => {
    if (phone) return type === "parent" ? colors.faint : type === TAG_LINK_KIND ? colors.info : colors.accent;
    return varColors[type] || edgeKinds.color(type);
  };
  const legend = (
    <>
      <div className="all-cards-graph-legend-row">
        <span className="all-cards-graph-legend-dot" />
        <span>{t("Note")}</span>
        <span className="all-cards-graph-legend-diamond" />
        <span>{t("Tag")}</span>
      </div>
      <div className="all-cards-graph-legend-note">{t("Bigger = more links")}</div>
      {phone && <div className="all-cards-graph-legend-note">{t("Coloured point = tag colour")}</div>}
      {visibleTypes.map((spec) => (
        <div key={spec.kind} className="all-cards-graph-legend-row">
          <span
            className="all-cards-graph-legend-swatch"
            style={{ "--legend-color": phone ? lineColor(spec.kind) : spec.colorVar ? `var(${spec.colorVar})` : spec.color } as CSSProperties}
          />
          {/* Reader-facing relation name, never the schema identifier. */}
          <span>{edgeKinds.label(spec.kind)}</span>
        </div>
      ))}
    </>
  );
  const capNotice = capped ? t("Showing {shown} of {total} cards", { shown: cappedNodes.length, total: totalNodes }) : null;
  const hiddenChoices = !focus && view.isolatedNotes + view.emptyTags > 0;
  const litFolder = fold && lit && fold.folders.has(lit.id) ? cappedNodes.find((n) => n.id === lit.id) : undefined;

  // The canvas is a picture to a screen reader, so the same notes are offered
  // as a list of buttons (each opens its note), with how many links it has. A
  // tag line counts as a link: it is a line on the picture, and the list should
  // match what a sighted person sees.
  const linkCounts = useMemo(() => lineCounts(graphData.links), [graphData]);
  useEffect(() => {
    containerRef.current?.querySelector("canvas")?.setAttribute("aria-hidden", "true");
  }, [ready, size]);

  return (
    <div ref={containerRef} className="all-cards-graph-wrap">
      <ul className="u-sr-only" aria-label={t("Notes in the graph")}>
        {folded && (
          <li>
            <Pressable type="button" onClick={() => setOpenedGroupFor(focus!.centerId)}>{t("Sub-notes {n}", { n: childIds.length })}</Pressable>
          </li>
        )}
        {cappedNodes.map((n) => (
          <li key={n.id}>
            {fold?.folders.has(n.id) && (
              <Pressable type="button" aria-expanded={fold.folders.get(n.id)!.open} onClick={() => toggleFolder(n.id)}>
                {fold.folders.get(n.id)!.open
                  ? t("Collapse {title}", { title: displayTitle(n.title) })
                  : t("Expand {title}, {n} notes", { title: displayTitle(n.title), n: fold.folders.get(n.id)!.count })}
              </Pressable>
            )}
            <Pressable type="button" aria-current={n.id === selectedNodeId ? "true" : undefined} onClick={() => onNodeClick(n.id)}>
              {t("{title}, {n} links", { title: `${isTag(n) ? "#" : ""}${displayTitle(n.title)}`, n: linkCounts.get(n.id) ?? 0 })}
            </Pressable>
          </li>
        ))}
      </ul>
      <Pressable type="button" className="all-cards-graph-fit" onClick={fitGraph} aria-label={t("Fit graph")} title={t("Fit graph")}><Maximize2 size={16} /></Pressable>
      {(phone ? graphData.nodes.length > 0 : hiddenChoices) && (
        <div className="all-cards-graph-display" ref={displayMenu.anchor}>
          <Pressable type="button" className="all-cards-graph-display-button" aria-haspopup="menu" aria-expanded={displayOpen}
            onClick={() => setDisplayOpen((open) => !open)}>
            <SlidersHorizontal size={16} aria-hidden="true" /><span>{t("Display")}</span>
          </Pressable>
          {displayOpen && (
            <Menu popover={displayMenu} label={t("Display")} sheet={phone}>
              {hiddenChoices && <MenuLabel>{t("Also draw")}</MenuLabel>}
              {hiddenChoices && view.isolatedNotes > 0 && (
                <MenuItem keepOpen checked={show.isolatedNotes} onSelect={() => setShow((s) => ({ ...s, isolatedNotes: !s.isolatedNotes }))}>
                  {isolatedFit < view.isolatedNotes
                    ? t("Notes with no links ({shown} of {n} fit)", { shown: isolatedFit, n: view.isolatedNotes })
                    : t("Notes with no links ({n})", { n: view.isolatedNotes })}
                </MenuItem>
              )}
              {hiddenChoices && view.emptyTags > 0 && (
                <MenuItem keepOpen checked={show.emptyTags} onSelect={() => setShow((s) => ({ ...s, emptyTags: !s.emptyTags }))}>
                  {t("Tags with no notes ({n})", { n: view.emptyTags })}
                </MenuItem>
              )}
              {phone && (
                <div role="none" className="all-cards-graph-menu-legend">
                  {legend}
                  {capNotice && <div className="all-cards-graph-legend-note">{capNotice}</div>}
                </div>
              )}
            </Menu>
          )}
        </div>
      )}
      {!phone && capNotice && (
        <div className="all-cards-graph-cap-notice">{capNotice}</div>
      )}
      {!phone && graphData.nodes.length > 0 && (
        <div className="all-cards-graph-legend">{legend}</div>
      )}
      {litFolder && (
        <Pressable type="button" className="all-cards-graph-open-folder" onClick={() => onNodeClick(litFolder.id)}>
          {t("Open {title}", { title: displayTitle(litFolder.title) })}
        </Pressable>
      )}
      {ready && <ForceGraph2D
        ref={fgRef}
        graphData={graphData}
        width={size.width}
        height={size.height}
        nodeCanvasObject={paintNode}
        nodePointerAreaPaint={paintPointerArea}
        nodeCanvasObjectMode={() => "replace"}
        linkColor={(link: GraphLink) => {
          // With a point lit, only its own lines keep their colour.
          if (lit && !touches(link, lit.id)) return colors.line;
          return lineColor(link.type ?? "");
        }}
        linkWidth={(link: GraphLink) => (link.type === TAG_LINK_KIND ? 0.8 : 1.2) * (lit && touches(link, lit.id) ? 1.6 : 1)}
        linkDirectionalArrowLength={arrows ? 4 : 0}
        linkDirectionalArrowRelPos={1}
        linkCurvature={(link: GraphLink) => link.type === "parent" ? 0.25 : 0}
        onNodeClick={(node: GraphNode) => {
          if (node.id === CHILD_GROUP_ID && focus) setOpenedGroupFor(focus.centerId);
          else if (typeof node.id !== "string") return;
          else if (focus) onNodeClick(node.id);
          else if (fold?.folders.has(node.id)) {
            // A folder's tap opens or closes it; the note itself opens from the button below.
            toggleFolder(node.id);
          } else {
            const step = tapStep(lit?.id ?? null, node.id);
            setLitId(step.lit);
            if (step.open) onNodeClick(step.open);
          }
        }}
        onBackgroundClick={() => setLitId(null)}
        onRenderFramePost={paintNames}
        onZoom={({ k }: { k: number }) => { zoomRef.current = k; }}
        cooldownTicks={120}
        // Hard wall-clock bound so the simulation always pauses when it settles
        // (or after 8s for a dense graph) instead of re-running forever and
        // pinning the main thread — pairs with the node cap above.
        cooldownTime={8000}
        onEngineStop={fitWhenSettled}
        d3AlphaDecay={0.02}
        d3VelocityDecay={0.3}
        backgroundColor="transparent"
      />}
    </div>
  );
}
