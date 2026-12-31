// The graph of the whole workspace, on a phone and a computer alike: a map looked at now and
// then, not a way to find a note. A blob per top folder, one folder's own page, and the notes
// nothing links to. What is drawn is graphVisibility's; where it goes is graphPage's.

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Search, SlidersHorizontal } from "lucide-react";
import { Button, Menu, MenuItem, MenuLabel, Pressable, usePopover } from "../../components/ui";
import { PhonePageHead } from "../../components/phone";
import MemberList from "../../components/MemberList";
import { useDismiss } from "../../hooks/useEscapeKey";
import type { ContentNode, NodeEdge, Tag } from "../../lib/api";
import { t } from "../../lib/i18n";
import { displayTitle } from "../../lib/noteLabel";
import { observeSize } from "../../lib/observeSize";
import { openSearch } from "../../lib/searchRequest";
import { getPrefJson, PREFS, setPrefJson } from "../../lib/prefs";
import { personalSpaceId } from "../../lib/spacesState";
import { createLabelPlacer, tapStep } from "./graphInteraction";
import { workspaceGraphData } from "./graphData";
import { levelOf, LOOSE_GROUP, MORE_GROUP } from "./graphGroups";
import { textWidth, type Spot } from "./graphLayout";
import { drawPage, linkCounts, type Page, type PageMemory } from "./graphPage";
import { usePanZoom, WHOLE, type View } from "./panZoom";
import "./WorkspaceGraph.css";

/** The page of the notes nothing links to. */
const UNLINKED = "__unlinked__";
/** How close (screen px) a tap or the mouse has to be to a point to be on it. */
const FINGER = 22;
const POINTER = 8;
/** A screen this wide has room for some names on the whole page. */
const ROOMY = 700;
const NAMES_PER_BLOB = 3;
/** Screen px a name keeps from the side of the screen. */
const NAME_EDGE = 4;

type Saved = { pages: Record<string, PageMemory> };

/** Where things were last time (this device, this account). */
function saved(): Record<string, PageMemory> {
  return (getPrefJson(PREFS.graphPlaces) as Partial<Saved> | null)?.pages ?? {};
}

/** A page: the whole, a folder, the unlinked notes, or (`only`) the inside of a 「其他資料夾」 blob. */
type Step = { key: string | null; only?: string[]; path: string };

type Props = {
  nodes: ContentNode[];
  edges: NodeEdge[];
  tags: Tag[];
  selectedNodeId: string | null;
  onNodeClick: (id: string) => void;
  /** The window is in its phone layout: the unlinked notes are a page, not a column beside. */
  phone?: boolean;
};

/** Back (and Esc) leaves one page. One of these is mounted for each page below the whole. */
function BackStep({ onBack }: { onBack: () => void }) {
  useDismiss(onBack, true);
  return null;
}

export default function WorkspaceGraph({ nodes, edges, tags, selectedNodeId, onNodeClick, phone = false }: Props) {
  const { byId, notes, links, tree } = useMemo(
    () => workspaceGraphData(nodes, edges, tags, personalSpaceId()), [nodes, edges, tags]);
  const counts = useMemo(() => linkCounts(links), [links]);
  const [stack, setStack] = useState<Step[]>([]);
  const top = stack.at(-1);
  // A folder that is gone (deleted, or its last sub-note moved) leaves its page.
  const gone = !!top?.key && top.key !== UNLINKED && top.key !== LOOSE_GROUP && !tree.childrenOf.has(top.key);
  if (gone) setStack(stack.slice(0, -1));
  const key = gone ? null : top?.key ?? null;
  const only = gone ? undefined : top?.only;
  const back = () => setStack((s) => s.slice(0, -1));

  const [views, setViews] = useState<Record<string, View>>({});
  const [picked, setPicked] = useState<{ page: string; id: string } | null>(null);
  const [folderLines, setFolderLines] = useState(false);
  const [onlyTag, setOnlyTag] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = usePopover<HTMLButtonElement>({ open: menuOpen, onClose: () => setMenuOpen(false), placement: "bottom-end" });
  const [hover, setHover] = useState<string | null>(null);
  const [column, setColumn] = useState(false);
  const pageKey = (gone ? "" : top?.path) ?? "";
  const view = views[pageKey] ?? WHOLE;
  const setView = (next: View) => setViews((all) => ({ ...all, [pageKey]: next }));
  const lit = picked?.page === pageKey ? picked.id : null;
  const setLit = (id: string | null) => setPicked(id ? { page: pageKey, id } : null);

  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0, px: 14 });
  const hasCanvas = !phone || key !== UNLINKED;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    return observeSize(el, ([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      const height = Math.floor(entry.contentRect.height);
      const px = parseFloat(getComputedStyle(el).fontSize) || 14;
      setSize((was) => was.width === width && was.height === height && was.px === px ? was : { width, height, px });
    });
  }, [hasCanvas]);
  const { width, height, px } = size;
  const area = useMemo(() => ({ width, height }), [width, height]);

  // Where things were: written back after every drawing.
  const memory = useRef<Record<string, PageMemory> | null>(null);
  const nameOf = useMemo(() => (id: string) => displayTitle(byId.get(id)?.title ?? ""), [byId]);
  const names: Record<string, string> = useMemo(() => ({ [LOOSE_GROUP]: t("Not in a folder"), [MORE_GROUP]: t("Other folders") }), []);
  // 「只看標籤」: a tag that no note carries any more is no filter.
  const visible = useMemo(() => {
    const carrying = onlyTag ? links.filter((l) => l.tag && l.target === onlyTag).map((l) => l.source) : [];
    return carrying.length ? new Set(carrying) : null;
  }, [links, onlyTag]);
  const page: Page | null = useMemo(() => {
    if (!area.width || !area.height || key === UNLINKED) return null;
    memory.current ??= saved();
    return drawPage({ tree, links, nameOf, key, only, visible, area, px, memory: memory.current[pageKey], keepFoot: phone }, names);
  }, [tree, links, nameOf, names, key, only, pageKey, visible, area, px, phone]);
  useEffect(() => {
    if (!page || !memory.current) return;
    memory.current[pageKey] = page.memory;
    setPrefJson(PREFS.graphPlaces, { pages: memory.current } satisfies Saved);
  }, [page, pageKey]);

  const unlinked = notes.filter((n) => !counts.get(n.id) && (!visible || visible.has(n.id)));
  const tagChoices = [...new Set(links.filter((l) => l.tag).map((l) => l.target))]
    .map((id) => ({ id, name: nameOf(id) })).sort((a, b) => a.name.localeCompare(b.name));

  const groupName = (id: string) => names[id] ?? nameOf(id);
  const onWhole = !!only || key === null;
  const enter = (id: string) => {
    const step: Step = id === MORE_GROUP
      ? { key, only: page?.merged ?? [], path: `${pageKey}+` }
      : { key: id, path: id };
    setStack((s) => [...s, step]);
    setPicked(null);
    setHover(null);
  };
  // A portal leads to another folder: one step from the whole, so Back goes there.
  const jump = (id: string) => {
    setStack(id === MORE_GROUP ? [] : [{ key: id, path: id }]);
    setPicked(null);
    setHover(null);
  };

  /** What is at `at` (in the picture), `z` screen pixels to one of its own. */
  const under = (at: Spot, z: number, mouse: boolean) => {
    if (!page) return null;
    const reach = (r: number) => Math.max(r * Math.sqrt(z), mouse ? POINTER : FINGER) / z;
    const off = (p: Spot) => Math.hypot(p.x - at.x, p.y - at.y);
    // A name keeps its size on the screen, under its point.
    const onName = (d: { x: number; y: number; r: number; name: string }) => {
      const c = nameCentre(d, z, px);
      return Math.abs(at.x - c.x) * 2 * z <= textWidth(d.name, px) && Math.abs(at.y - c.y) * 2 * z <= px * 1.4;
    };
    const named = new Set(page.names.map((n) => n.id));
    // A note inside a blob is not a target of its own: on the whole page the blob is, so a click
    // anywhere on a group goes into it, however closely its notes sit.
    const dot = page.dots
      .filter((d) => d.own && (off(d) <= reach(d.r) || named.has(d.id) && onName(d)))
      .sort((a, b) => off(a) - off(b))[0];
    if (dot) return { kind: "dot" as const, id: dot.id, tag: dot.tag };
    const portal = page.portals.find((p) => off(p) <= reach(p.r) || onName(p));
    if (portal) return { kind: "portal" as const, id: portal.id };
    const blob = page.blobs.find((b) => inside(b.box, at));
    return blob ? { kind: "blob" as const, id: blob.id } : null;
  };
  const tap = (at: Spot, seen: View, twice: boolean, mouse: boolean) => {
    const hit = under(at, seen.z, mouse);
    if (hit?.kind === "portal") return jump(hit.id);
    if (hit?.kind === "dot") {
      const step = tapStep(lit, hit.id);
      setLit(step.lit);
      if (step.open && !hit.tag) onNodeClick(step.open);
      return;
    }
    // A mouse already saw the group's lines by resting on it, so its click goes in.
    if (hit?.kind === "blob") return mouse || lit === hit.id ? enter(hit.id) : setLit(hit.id);
    setLit(null);
    if (twice) setView(WHOLE);
  };
  const touch = usePanZoom(area, view, setView, tap, (at, z) => setHover(at ? under(at, z, true)?.id ?? null : null));

  const title = key === null && !only ? t("Graph") : only ? groupName(MORE_GROUP) : key === UNLINKED ? t("Notes nobody links to") : groupName(key!);
  const deeper = !!top && !gone;
  const display = (
    <>
      <Button ref={menu.anchor} type="button" variant="icon" size="sm" aria-haspopup="menu" aria-expanded={menuOpen}
        aria-label={t("Display")} title={t("Display")} onClick={() => setMenuOpen((open) => !open)}>
        <SlidersHorizontal size={20} aria-hidden="true" />
      </Button>
      {menuOpen && (
        <Menu popover={menu} label={t("Display")} sheet={phone}>
          {hasCanvas && <MenuItem onSelect={() => { setView(WHOLE); setPicked(null); }}>{t("Fit graph")}</MenuItem>}
          {hasCanvas && <MenuItem checked={folderLines} onSelect={() => setFolderLines((on) => !on)}>{t("Folder lines")}</MenuItem>}
          {tagChoices.length > 0 && <MenuLabel>{t("Only notes with a tag")}</MenuLabel>}
          {tagChoices.map((tag) => (
            <MenuItem key={tag.id} checked={onlyTag === tag.id} onSelect={() => setOnlyTag((on) => on === tag.id ? null : tag.id)}>
              {`#${tag.name}`}
            </MenuItem>
          ))}
          <div role="none" className="workspace-graph-legend">
            <span>{t("Bigger = more links")}</span>
            <span>{t("Point = note, diamond = tag")}</span>
          </div>
        </Menu>
      )}
    </>
  );
  const unlinkedLabel = t("Notes nobody links to ({n})", { n: unlinked.length });

  // The note or folder just tapped, named under the picture with the way in.
  const litDot = page && lit ? page.dots.find((d) => d.id === lit && (d.own || !page.blobs.some((b) => b.id === lit))) : undefined;
  const litBlob = page && lit && !litDot ? page.blobs.find((b) => b.id === lit) : undefined;

  const groups = new Map<string, ContentNode[]>();
  const listing = key === UNLINKED || !phone && column;
  if (listing) {
    for (const blob of levelOf(tree, null).blobs) {
      const inBlob = new Set(blob.noteIds);
      const loose = unlinked.filter((n) => inBlob.has(n.id));
      if (loose.length) groups.set(blob.id, loose);
    }
  }
  const list = (
    <div className="workspace-graph-list">
      {[...groups].map(([id, members]) => (
        <section key={id}>
          <h2 className="workspace-graph-group-name">{groupName(id)}</h2>
          <MemberList flat nodes={members} fields={[]} onOpenNode={onNodeClick} />
        </section>
      ))}
    </div>
  );
  const lightUp = (id: string) => ({ onFocus: () => setHover(id), onBlur: () => setHover(null) });

  return (
    <>
      <PhonePageHead title={title} back={deeper ? { label: t("Back"), onBack: back } : undefined} primary={display} />
      {stack.map((_, depth) => <BackStep key={depth} onBack={back} />)}
      <div className="node-lens-pane node-lens-graph phone-page-window">
      {!phone && (
        <header className="node-lens-header workspace-graph-header">
          {deeper && (
            <Button type="button" variant="icon" size="sm" onClick={back} title={t("Back")} aria-label={t("Back")}>
              <ArrowLeft size={16} aria-hidden="true" />
            </Button>
          )}
          <h2 className="node-lens-title">{title}</h2>
          <div className="node-lens-actions">
            {unlinked.length > 0 && (
              <Button type="button" size="sm" aria-expanded={column} onClick={() => setColumn((open) => !open)}>{unlinkedLabel}</Button>
            )}
            <Button type="button" variant="icon" size="sm" onClick={openSearch} title={t("Search")} aria-label={t("Search")}>
              <Search size={16} aria-hidden="true" />
            </Button>
            {display}
          </div>
        </header>
      )}
      <div className="workspace-graph">
        {!hasCanvas ? list : (
          <>
            <ul className="u-sr-only" aria-label={t("Notes in the graph")}>
              {page?.blobs.map((b) => (
                <li key={b.id}>
                  <Pressable type="button" {...lightUp(b.id)} onClick={() => enter(b.id)}>
                    {t("Folder {title}, {n} notes", { title: groupName(b.id), n: b.noteIds.length })}
                  </Pressable>
                </li>
              ))}
              {page?.portals.map((p) => (
                <li key={`portal ${p.id}`}>
                  <Pressable type="button" {...lightUp(p.id)} onClick={() => jump(p.id)}>
                    {t("Go to {title}, {n} links", { title: groupName(p.id), n: p.count })}
                  </Pressable>
                </li>
              ))}
              {page?.notes.map((id) => (
                <li key={id}>
                  <Pressable type="button" aria-current={id === selectedNodeId ? "true" : undefined} {...lightUp(id)} onClick={() => onNodeClick(id)}>
                    {t("{title}, {n} links", { title: nameOf(id), n: counts.get(id) ?? 0 })}
                  </Pressable>
                </li>
              ))}
            </ul>
            <div ref={box} className="workspace-graph-canvas">
              {page && (
                <svg width={area.width} height={area.height} aria-hidden="true" {...touch}>
                  <Picture page={page} view={view} px={px} lit={lit ?? hover} selected={selectedNodeId}
                    folderLines={folderLines} onWhole={onWhole} roomy={area.width >= ROOMY} width={area.width} />
                </svg>
              )}
              {(litDot || litBlob) && (
                <div className="workspace-graph-picked">
                  <span className="workspace-graph-picked-name">
                    {litDot ? t("{title}, {n} links", { title: nameOf(litDot.id), n: litDot.links })
                      : t("{title}, {n} notes", { title: groupName(litBlob!.id), n: litBlob!.noteIds.length })}
                  </span>
                  {!litDot?.tag && (
                    <Button type="button" size="sm" onClick={() => litDot ? onNodeClick(litDot.id) : enter(litBlob!.id)}>
                      {t("Open it")}
                    </Button>
                  )}
                </div>
              )}
            </div>
            {phone && key === null && !only && unlinked.length > 0 && (
              <Pressable type="button" className="workspace-graph-unlinked" onClick={() => enter(UNLINKED)}>
                {unlinkedLabel}
              </Pressable>
            )}
            {!phone && column && unlinked.length > 0 && <aside className="workspace-graph-column" aria-label={t("Notes nobody links to")}>{list}</aside>}
          </>
        )}
      </div>
      </div>
    </>
  );
}

const inside = (b: { x: number; y: number; w: number; h: number }, at: Spot) =>
  Math.abs(at.x - b.x) * 2 <= b.w && Math.abs(at.y - b.y) * 2 <= b.h;

const diamond = (x: number, y: number, r: number) => `M${x} ${y - r}l${r} ${r}-${r} ${r}-${r}-${r}z`;

/** The least of a line between two groups that is seen, however close they stand. */
const SEEN_LINE = 28;

/** The bent line between two places, as its start, its bend and its end. An end with a radius (a group's blob) is met at its rim, not at its middle —
 *  a little further in where the two stand so close that nothing of the line would be left between them. */
function bent(a: Spot, b: Spot, bend: number, ra = 0, rb = 0): [Spot, Spot, Spot] {
  const apart = Math.hypot(b.x - a.x, b.y - a.y);
  const reach = Math.max(0, SEEN_LINE - (apart - ra - rb)) / 2;
  const [stopA, stopB] = [ra && Math.max(0, ra - reach), rb && Math.max(0, rb - reach)];
  const c = { x: (a.x + b.x) / 2 - (b.y - a.y) * bend, y: (a.y + b.y) / 2 + (b.x - a.x) * bend };
  const mix = (p: Spot, q: Spot, t: number): Spot => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  /** The point of the line's three that belongs to the shares `t` and `u`: with t = u, the point of the line itself. */
  const on = (t: number, u: number) => mix(mix(a, c, t), mix(c, b, t), u);
  const inside = (t: number, m: Spot, r: number) => { const at = on(t, t); return Math.hypot(at.x - m.x, at.y - m.y) < r; };
  // Halving: the line leaves the first circle once, and enters the second once.
  let from = 0, to = 1;
  for (let step = 0.5; step > 1e-4; step /= 2) {
    if (stopA && inside(from + step, a, stopA)) from += step;
    if (stopB && inside(to - step, b, stopB)) to -= step;
  }
  return [on(from, from), on(from, to), on(to, to)];
}
const curve = (...line: Parameters<typeof bent>): string => {
  const [start, middle, end] = bent(...line);
  return `M${start.x} ${start.y}Q${middle.x} ${middle.y} ${end.x} ${end.y}`;
};
const BUNDLE_BEND = 0.14;

/** Where a point's name is written: under it, the same distance on the screen at every zoom. */
const nameCentre = (d: { x: number; y: number; r: number }, z: number, px: number): Spot =>
  ({ x: d.x, y: d.y + d.r / Math.sqrt(z) + (px * 0.7 + 1) / z });

/** The page as SVG. Positions follow the zoom; letters keep their size on the screen. */
function Picture({ page, view, px, lit, selected, folderLines, onWhole, roomy, width }: {
  page: Page; view: View; px: number; lit: string | null; selected: string | null;
  folderLines: boolean; onWhole: boolean; roomy: boolean; width: number;
}) {
  const dots = new Map<string, Spot>(page.dots.map((d) => [d.id, d]));
  // A line's end on a folder's page is the blob or portal that stands for the note, not the note's dot.
  // It carries the radius its lines stop at: a blob's own; none for a dot or a portal, which are drawn over them.
  // (A folder's blob and the folder's own note share an id, so the radius is never looked up by id.)
  type End = Spot & { rim?: number };
  const ends = new Map<string, End>(page.dots.map((d) => [d.id, { x: d.x, y: d.y }]));
  if (!onWhole) {
    for (const b of page.blobs) ends.set(b.id, { x: b.x, y: b.y, rim: b.r });
    for (const p of page.portals) ends.set(p.id, { x: p.x, y: p.y });
  }
  const blobs = new Map(page.blobs.map((b) => [b.id, b]));
  const z = view.z;
  const dotScale = 1 / Math.sqrt(z);
  const nameAt = (d: { x: number; y: number; r: number }) => nameCentre(d, z, px);
  /** A note inside a blob, not a point of this page's own (on a folder's page such a note is not drawn). */
  const inBlob = (d: { own?: boolean }) => !d.own;

  // With a blob lit on the whole page, its bundles are drawn link by link.
  const open = onWhole && lit && blobs.has(lit) ? lit : null;
  const lines = page.lines.filter((l) => (l.kind !== "folder" || folderLines) && (l.kind !== "bundle" || (l.a !== open && l.b !== open)));
  const neighbours = new Set(lit && !open && (dots.has(lit) || blobs.has(lit)) ? [lit] : []);
  if (neighbours.size) for (const l of page.lines) {
    if (l.a === lit) neighbours.add(l.b);
    if (l.b === lit) neighbours.add(l.a);
  }
  const dim = (id: string) => neighbours.size > 0 && !neighbours.has(id);
  /** A name that must be written (the lit note's, or one with a place of its own seen zoomed in) slides in from the edge. */
  const inScreen = (at: Spot, w: number): Spot => {
    const half = Math.max(0, (width - w) / 2 - NAME_EDGE);
    const x = Math.min(Math.max(view.x + at.x * z, width / 2 - half), width / 2 + half);
    return { x: (x - view.x) / z, y: at.y };
  };

  // Names with a place of their own, then as many of the others as there is room for, best-linked first.
  const placer = createLabelPlacer();
  /** The whole name is inside the screen's width (the picture's own names are placed so; these are not). */
  const onScreen = (at: Spot, w: number) => Math.abs(view.x + at.x * z - width / 2) <= (width - w) / 2 - NAME_EDGE;
  const room = (at: Spot, w: number, h: number) => onScreen(at, w) && placer.tryPlace({ x: at.x * z, y: at.y * z - h / 2, w, h });
  for (const b of [...page.blobs, ...page.portals]) {
    placer.block({ x: b.box.x * z, y: (b.box.y - b.box.h / 2) * z, w: b.box.w * z, h: b.box.h * z });
  }
  const own = new Set(page.names.map((n) => n.id));
  const written = onWhole ? [] : page.dots
    .filter((d) => !inBlob(d) && (d.links > 0 || d.tag || d.id === lit))
    .sort((a, b) => Number(b.id === lit) - Number(a.id === lit) || Number(own.has(b.id)) - Number(own.has(a.id)) || b.links - a.links)
    .filter((d) => {
      const fits = room(nameAt(d), textWidth(d.name, px), px * 1.4);
      return d.id === lit || own.has(d.id) || fits;
    });
  // A wide screen names the best-linked notes of each group too, where nothing is covered.
  if (onWhole && roomy) {
    const small = px * 0.85;
    const inside = new Map<string, number>();
    const taken = createLabelPlacer();
    for (const b of page.blobs) taken.block({ x: b.x * z, y: (b.y + b.r) * z, w: b.box.w * z, h: px * 1.6 });
    for (const d of page.dots) taken.block({ x: d.x * z, y: (d.y - d.r) * z, w: 2 * d.r * z, h: 2 * d.r * z });
    // Two groups close together show little of their line: no name goes over that.
    for (const l of page.lines) {
      const a = l.kind === "bundle" && blobs.get(l.a), b = l.kind === "bundle" && blobs.get(l.b);
      if (!a || !b) continue;
      const [from, , to] = bent(a, b, BUNDLE_BEND, a.r, b.r);
      const [w, h] = [Math.abs(to.x - from.x), Math.abs(to.y - from.y)];
      if (Math.hypot(w, h) < 2 * SEEN_LINE) taken.block({ x: (from.x + to.x) / 2 * z, y: Math.min(from.y, to.y) * z - 2, w: w * z + 4, h: h * z + 4 });
    }
    for (const d of [...page.dots].filter((x) => x.links > 0).sort((a, b) => b.links - a.links)) {
      const group = page.standIn.get(d.id)!;
      if ((inside.get(group) ?? 0) >= NAMES_PER_BLOB) continue;
      const at = nameCentre(d, z, small);
      if (!onScreen(at, textWidth(d.name, small)) || !taken.tryPlace({ x: at.x * z, y: at.y * z - small * 0.7, w: textWidth(d.name, small), h: small * 1.4 })) continue;
      inside.set(group, (inside.get(group) ?? 0) + 1);
      written.push(d);
    }
  }

  return (
    <g transform={`translate(${view.x} ${view.y}) scale(${z})`} fontSize={px / z}>
      {page.blobs.map((b) => (
        <circle key={b.id} className={`workspace-graph-blob${b.id === lit ? " is-lit" : ""}`} data-blob={b.id} cx={b.x} cy={b.y} r={b.r} />
      ))}
      {lines.map((l) => {
        if (l.kind === "bundle") {
          const a = blobs.get(l.a), b = blobs.get(l.b);
          return a && b ? <path key={`b ${l.a} ${l.b}`} className="workspace-graph-line is-bundle" data-line="bundle" d={curve(a, b, BUNDLE_BEND, a.r, b.r)}
            strokeWidth={Math.min(4, 0.8 + Math.log2(l.count!))} /> : null;
        }
        const a = ends.get(l.a), b = ends.get(l.b);
        if (!a || !b) return null;
        const on = lit === l.a || lit === l.b;
        return <path key={`${l.kind} ${l.a} ${l.b}`} data-line={l.kind}
          className={`workspace-graph-line is-${l.kind}${on ? " is-lit" : ""}${neighbours.size && !on ? " is-dim" : ""}`}
          d={curve(a, b, l.kind === "folder" ? 0.25 : 0.1, a.rim, b.rim)} />;
      })}
      {open && page.pairs.filter(([a, b]) => page.standIn.get(a) === open || page.standIn.get(b) === open).map(([a, b]) => {
        const p = dots.get(a), q = dots.get(b);
        return p && q ? <path key={`f ${a} ${b}`} data-line="fanned" className="workspace-graph-line is-link is-lit" d={curve(p, q, BUNDLE_BEND)} /> : null;
      })}
      {page.dots.filter((d) => onWhole || !inBlob(d) || !blobs.has(d.id)).map((d) => {
        const r = d.r * dotScale;
        const tone = `workspace-graph-dot${d.links ? " is-linked" : ""}${d.tag ? " is-tag" : ""}${d.id === selected ? " is-open" : ""}${d.id === lit ? " is-lit" : ""}${!onWhole && dim(d.id) ? " is-dim" : ""}`;
        return d.tag
          ? <path key={d.id} className={tone} data-dot={d.id} d={diamond(d.x, d.y, r)} />
          : <circle key={d.id} className={tone} data-dot={d.id} cx={d.x} cy={d.y} r={d.id === selected ? r + 2 / z : r} />;
      })}
      {page.blobs.map((b) => (
        <text key={b.id} className="workspace-graph-name is-folder" x={b.x} y={b.y + b.r + (px * 0.8) / z} strokeWidth={4 / z}>{b.name}</text>
      ))}
      {page.portals.map((p) => (
        <g key={p.id}>
          <circle className={`workspace-graph-portal${p.id === lit ? " is-lit" : ""}`} data-portal={p.id} cx={p.x} cy={p.y} r={p.r * dotScale} />
          <text className="workspace-graph-count" x={p.x} y={p.y} fontSize={(px * 0.85) / z}>{p.count}</text>
          <text className="workspace-graph-name is-folder" {...nameAt(p)} strokeWidth={4 / z}>{p.name}</text>
        </g>
      ))}
      {written.map((d) => {
        const size = onWhole ? px * 0.85 : px;
        return (
          <text key={d.id} className={`workspace-graph-name${dim(d.id) && !onWhole ? " is-dim" : ""}`} data-name={d.id}
            fontSize={onWhole ? size / z : undefined} {...inScreen(nameCentre(d, z, size), textWidth(d.name, size))} strokeWidth={4 / z}>{d.name}</text>
        );
      })}
    </g>
  );
}
