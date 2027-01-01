// The graph of the whole workspace, on a phone and a computer alike: a map looked at now and
// then, not a way to find a note. A blob per top folder, one folder's own page, and the notes
// nothing links to. What is drawn is graphVisibility's; where it goes is graphPage's.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefCallback, type RefObject } from "react";
import { ArrowLeft, Search, SlidersHorizontal } from "lucide-react";
import { Button, Menu, MenuItem, MenuLabel, Pressable, usePopover } from "../../components/ui";
import { PhonePageHead } from "../../components/phone";
import MemberList from "../../components/MemberList";
import { useDismiss } from "../../hooks/useEscapeKey";
import type { ContentNode, NodeEdge, Tag } from "../../lib/api";
import { t } from "../../lib/i18n";
import { displayTitle } from "../../lib/noteLabel";
import { reducedMotion } from "../../lib/mediaQuery";
import { observeSize } from "../../lib/observeSize";
import { onPageHide } from "../../lib/pageHide";
import { openSearch } from "../../lib/searchRequest";
import { getPrefJson, PREFS, setPrefJson } from "../../lib/prefs";
import { personalSpaceId } from "../../lib/spacesState";
import { createLabelPlacer, tapStep } from "./graphInteraction";
import { workspaceGraphData } from "./graphData";
import { levelOf, LOOSE_GROUP, MORE_GROUP, standIns, subtree } from "./graphGroups";
import { LINE_EMS, textWidth, type Spot } from "./graphLayout";
import { createMotion, type Body, type Holding, type Motion } from "./graphMotion";
import { drawPage, linkCounts, placing, type Page, type PageMemory } from "./graphPage";
import { usePanZoom, WHOLE, type Hold, type View } from "./panZoom";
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

/** More points than this to place would hold the screen up: the circles are drawn first, and the places
 *  worked out in slices of `SLICE_MS`. */
const AT_ONCE = 300;
const SLICE_MS = 40;

/** 2: places made before unlinked notes left the picture are not carried over. */
const PLACES = 2;
type Saved = { version: number; pages: Record<string, PageMemory> };

/** Where things were last time (this device, this account). */
function saved(): Record<string, PageMemory> {
  const was = getPrefJson(PREFS.graphPlaces) as Partial<Saved> | null;
  return was?.version === PLACES ? was.pages ?? {} : {};
}

/** A page: the whole, a folder, the unlinked notes (`within` a folder, or all), or (`only`) the inside of a
 *  「其他資料夾」 blob. */
type Step = { key: string | null; only?: string[]; within?: string; path: string };

/** What moves: a blob, or a note's or tag's dot (a folder's blob and its own note share an id). */
const blobBody = (id: string) => `b ${id}`;
const dotBody = (id: string) => `d ${id}`;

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
  const within = top?.within;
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
  // A lot of places to work out is done after the circles are on the screen.
  const work = useMemo(() => {
    if (key === UNLINKED) return null;
    memory.current ??= saved();
    const found = placing({ tree, links, key, only, memory: memory.current[pageKey] });
    return found.size > AT_ONCE ? found : null;
  }, [tree, links, key, only, pageKey]);
  const places = useSliced(work?.steps);
  const pending = !!work && !places;
  /** The last whole picture: it stays while the places are worked out again. */
  const whole = useRef<{ pageKey: string; page: Page } | null>(null);
  const page: Page | null = useMemo(() => {
    if (!area.width || !area.height || key === UNLINKED) return null;
    if (pending && whole.current?.pageKey === pageKey) return whole.current.page;
    memory.current ??= saved();
    const was = memory.current[pageKey];
    return drawPage({ tree, links, nameOf, key, only, visible, area, px, keepFoot: phone, circlesOnly: pending,
      memory: places ? { ...was, places: { ...was?.places, ...places } } : was }, names);
  }, [tree, links, nameOf, names, key, only, pageKey, visible, area, px, phone, pending, places]);
  useEffect(() => {
    if (!page || !memory.current || pending || page.circlesOnly) return;
    whole.current = { pageKey, page };
    memory.current[pageKey] = page.memory;
    setPrefJson(PREFS.graphPlaces, { version: PLACES, pages: memory.current } satisfies Saved);
  }, [page, pageKey, pending]);

  // The notes nothing links to, of the folder this page is (or, on their own page, came from).
  const folderOfList = key === UNLINKED ? within : key;
  const inFolder = useMemo(() => !folderOfList ? null : folderOfList === LOOSE_GROUP
    ? new Set(standIns(levelOf(tree, LOOSE_GROUP)).keys()) : new Set(subtree(tree, folderOfList)), [tree, folderOfList]);
  const unlinked = notes.filter((n) => !counts.get(n.id) && (!visible || visible.has(n.id)) && (!inFolder || inFolder.has(n.id)));
  const tagChoices = [...new Set(links.filter((l) => l.tag).map((l) => l.target))]
    .map((id) => ({ id, name: nameOf(id) })).sort((a, b) => a.name.localeCompare(b.name));

  const groupName = (id: string) => names[id] ?? nameOf(id);
  const onWhole = !!only || key === null;
  const enter = (id: string) => {
    const step: Step = id === MORE_GROUP
      ? { key, only: page?.merged ?? [], path: `${pageKey}+` }
      : id === UNLINKED ? { key: id, within: key ?? undefined, path: `${pageKey}~` }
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
    const onName = (d: { x: number; y: number; r: number }, lines: readonly string[]) => {
      const c = nameCentre(d, z, px);
      const y = at.y - c.y;
      return Math.abs(at.x - c.x) * 2 * z <= Math.max(...lines.map((l) => textWidth(l, px)))
        && y * z >= -px * 0.7 && y * z <= px * (0.7 + LINE_EMS * (lines.length - 1));
    };
    const named = new Set(page.names.map((n) => n.id));
    // A note inside a blob is not a target of its own: on the whole page the blob is, so a click
    // anywhere on a group goes into it, however closely its notes sit.
    const own = page.dots.filter((d) => d.own);
    const dot = nearestDot(own, at, z, mouse) ?? own.filter((d) => named.has(d.id) && onName(d, [d.name])).sort((a, b) => off(a) - off(b))[0];
    if (dot) return { kind: "dot" as const, id: dot.id, tag: dot.tag };
    const portal = page.portals.find((p) => off(p) <= reach(p.r) || onName(p, p.lines));
    if (portal) return { kind: "portal" as const, id: portal.id };
    const blob = page.blobs.find((b) => inside(b.box, at));
    return blob ? { kind: "blob" as const, id: blob.id } : null;
  };
  const followers = useFollowers();
  const moving = useMotion(page?.circlesOnly ? null : page, pageKey, followers);
  /** The body in the hand. */
  const [held, setHeld] = useState<string | null>(null);
  /** What a drag from `at` takes along: a point, else (not zoomed in, where a drag moves the picture) a blob. */
  const grab = (at: Spot, z: number, mouse: boolean): Hold | null => {
    const motion = moving.current;
    if (!page || !motion) return null;
    // Where each is now: it may still be on its way home.
    const drawn = page.dots.filter((d) => isDrawn(page, onWhole, d)).map((d) => {
      const { x, y } = motion.at(dotBody(d.id)) ?? d;
      return { id: d.id, r: d.r, x, y };
    });
    const dot = nearestDot(drawn, at, z, mouse);
    const blob = !dot && z <= 1 ? page.blobs.find((b) => inside(b.box, at)) : undefined;
    const body = dot ? dotBody(dot.id) : blob ? blobBody(blob.id) : null;
    if (!body || !motion.grab(body, at)) return null;
    setHeld(body);
    setPicked(null);
    return {
      move: (to) => moving.current?.move(to),
      release: () => { moving.current?.release(); setHeld(null); setHover(null); },
    };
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
  const touch = usePanZoom(area, view, setView, tap, (at, z) => setHover(at ? under(at, z, true)?.id ?? null : null), grab);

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

  // A folder nothing in which is linked has no picture: its page is the list of those notes.
  const blank = key !== UNLINKED && !!folderOfList && !!page && !page.circlesOnly && !page.blobs.length && !page.dots.length && unlinked.length > 0;
  const groups = new Map<string, ContentNode[]>();
  const listing = key === UNLINKED || blank || !phone && column;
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
          {/* On a folder's page there is one group, and its name is the page's. */}
          {!folderOfList && <h2 className="workspace-graph-group-name">{groupName(id)}</h2>}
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
            {unlinked.length > 0 && !blank && (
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
              {!blank && page?.notes.map((id) => (
                <li key={id}>
                  <Pressable type="button" aria-current={id === selectedNodeId ? "true" : undefined} {...lightUp(id)} onClick={() => onNodeClick(id)}>
                    {t("{title}, {n} links", { title: nameOf(id), n: counts.get(id) ?? 0 })}
                  </Pressable>
                </li>
              ))}
            </ul>
            <div ref={box} className="workspace-graph-canvas">
              {blank ? list : page && (
                <svg width={area.width} height={area.height} aria-hidden="true" {...touch}>
                  <Picture page={page} view={view} px={px} lit={held ? held.slice(2) : lit ?? hover} held={held} motion={moving.motion} follow={followers.follow} selected={selectedNodeId}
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
            {phone && !only && !blank && unlinked.length > 0 && (
              <Pressable type="button" className="workspace-graph-unlinked" onClick={() => enter(UNLINKED)}>
                {unlinkedLabel}
              </Pressable>
            )}
            {!phone && column && !blank && unlinked.length > 0 && <aside className="workspace-graph-column" aria-label={t("Notes nobody links to")}>{list}</aside>}
          </>
        )}
      </div>
      </div>
    </>
  );
}

/** The result of `steps`, run a slice at a time between frames; undefined until it is all done. */
function useSliced<T>(steps: Generator<undefined, T> | undefined): T | undefined {
  const [done, setDone] = useState<{ steps: Generator<undefined, T>; value: T } | null>(null);
  useEffect(() => {
    if (!steps) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slice = () => {
      const until = performance.now() + SLICE_MS;
      let next = steps.next();
      while (!next.done && performance.now() < until) next = steps.next();
      if (next.done) setDone({ steps, value: next.value });
      else timer = setTimeout(slice);
    };
    // After the frame that shows what there is already.
    const frame = requestAnimationFrame(() => { timer = setTimeout(slice); });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [steps]);
  return done && done.steps === steps ? done.value : undefined;
}

/** A note inside a blob is drawn, but not the one the blob itself is (a folder's page shows it as the blob). */
const isDrawn = (page: Page, onWhole: boolean, d: { id: string; own?: boolean }) =>
  onWhole || !!d.own || !page.blobs.some((b) => b.id === d.id);

/** The nearest point within reach of `at`, `z` screen pixels to one of the picture's. */
function nearestDot<T extends Spot & { r: number }>(dots: readonly T[], at: Spot, z: number, mouse: boolean): T | undefined {
  const off = (d: Spot) => Math.hypot(d.x - at.x, d.y - at.y);
  const reach = (r: number) => Math.max(r * Math.sqrt(z), mouse ? POINTER : FINGER) / z;
  return dots.filter((d) => off(d) <= reach(d.r)).sort((a, b) => off(a) - off(b))[0];
}

type Attrs = Record<string, string | number>;
/** Props for an element whose `attrs` depend on where the bodies in `keys` are: rendered with them now, and
 *  written to the element again on each frame that moves one, without React. */
type Follow = <A extends Attrs>(id: string, keys: readonly string[], attrs: () => A) => A & { ref: RefCallback<Element> };

type Followers = { follow: Follow; frame: (moved: ReadonlySet<string>) => void; all: () => void };

function useFollowers(): Followers {
  const [all] = useState(() => new Map<string, { element: Element; keys: readonly string[]; attrs: () => Attrs }>());
  const [api] = useState(() => ({
    all: () => {
      for (const { element, attrs } of all.values()) {
        for (const [name, value] of Object.entries(attrs())) element.setAttribute(name, String(value));
      }
    },
    follow: (<A extends Attrs>(id: string, keys: readonly string[], attrs: () => A) => ({
      ...attrs(),
      ref: (element: Element | null) => {
        if (element) all.set(id, { element, keys, attrs });
        else all.delete(id);
      },
    })) satisfies Follow as Follow,
    frame: (moved: ReadonlySet<string>) => {
      for (const { element, keys, attrs } of all.values()) {
        if (!keys.some((k) => moved.has(k))) continue;
        for (const [name, value] of Object.entries(attrs())) element.setAttribute(name, String(value));
      }
    },
  }));
  return api;
}

/** The moving parts of `page`. They spread out to their places the first time a page is seen. */
function useMotion(page: Page | null, pageKey: string, followers: Followers): RefObject<Motion | null> & { motion: Motion | null } {
  const { frame, all: writeAll } = followers;
  const motion = useMemo(() => {
    if (!page) return null;
    const groups = new Set(page.blobs.map((b) => b.id));
    const bodies: Body[] = [
      ...page.blobs.map((b) => ({ id: blobBody(b.id), x: b.x, y: b.y, r: b.r, group: true })),
      ...page.dots.map((d) => {
        const group = page.standIn.get(d.id);
        return { id: dotBody(d.id), x: d.x, y: d.y, r: d.r, ...(!d.own && group && groups.has(group) ? { parent: blobBody(group) } : {}) };
      }),
    ];
    const links = [
      ...page.ties,
      ...page.lines.filter((l) => l.kind === "tag").map((l) => [l.a, l.b] as const),
    ].map(([a, b]) => [dotBody(a), dotBody(b)] as const);
    return createMotion(bodies, links, { still: reducedMotion, onFrame: frame });
  }, [page, frame]);
  const current = useRef<Motion | null>(null);
  const opened = useRef<string | null>(null);
  /** What the motion before this one was in the middle of. */
  const carried = useRef<{ pageKey: string; holding: Holding | null; opening: boolean } | null>(null);
  useLayoutEffect(() => {
    current.current = motion;
    if (!motion) return;
    // The elements may still stand where the motion before left them.
    writeAll();
    const was = carried.current?.pageKey === pageKey ? carried.current : null;
    if (opened.current !== pageKey || was?.opening) {
      opened.current = pageKey;
      motion.open();
    }
    if (was?.holding && motion.grab(was.holding.id, was.holding.from)) motion.move(was.holding.to);
    const stopListening = onPageHide(motion.rest);
    return () => {
      stopListening();
      carried.current = { pageKey, holding: motion.holding(), opening: motion.opening() };
      motion.rest();
    };
  }, [motion, pageKey, writeAll]);
  return Object.assign(current, { motion });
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
function Picture({ page, view, px, lit, held, motion, follow, selected, folderLines, onWhole, roomy, width }: {
  page: Page; view: View; px: number; lit: string | null; held: string | null; motion: Motion | null; follow: Follow;
  selected: string | null; folderLines: boolean; onWhole: boolean; roomy: boolean; width: number;
}) {
  // Where a blob or a dot is now: its place in the page, unless it is on the move.
  const now = (body: string, home: Spot): Spot => motion?.at(body) ?? home;
  const blobAt = (b: Spot & { id: string }) => now(blobBody(b.id), b);
  const dotAt = (d: Spot & { id: string }) => now(dotBody(d.id), d);
  // A line's end on a folder's page is the blob or portal that stands for the note, not the note's dot.
  // It carries the radius its lines stop at: a blob's own; none for a dot or a portal, which are drawn over them.
  // (A folder's blob and the folder's own note share an id, so the radius is never looked up by id.)
  type End = { body: string; at: () => Spot; rim?: number };
  const dotEnd = (d: Spot & { id: string }): End => ({ body: dotBody(d.id), at: () => dotAt(d) });
  const blobEnd = (b: Spot & { id: string; r: number }): End => ({ body: blobBody(b.id), at: () => blobAt(b), rim: b.r });
  const dots = new Map(page.dots.map((d) => [d.id, dotEnd(d)]));
  const ends = new Map<string, End>(dots);
  if (!onWhole) {
    for (const b of page.blobs) ends.set(b.id, blobEnd(b));
    for (const p of page.portals) ends.set(p.id, { body: "", at: () => p });
  }
  const path = (id: string, a: End, b: End, bend: number) =>
    follow(id, [a.body, b.body], () => ({ d: curve(a.at(), b.at(), bend, a.rim, b.rim) }));
  const blobs = new Map(page.blobs.map((b) => [b.id, b]));
  const z = view.z;
  const dotScale = 1 / Math.sqrt(z);
  const nameAt = (d: { x: number; y: number; r: number }) => nameCentre(d, z, px);
  /** A note inside a blob, not a point of this page's own (on a folder's page such a note is not drawn). */
  const inBlob = (d: { own?: boolean }) => !d.own;

  // A folder's blob and its own note share an id: what is in the hand says which of the two it is.
  const heldDot = held?.startsWith("d ") ? held.slice(2) : null;
  const heldBlob = held?.startsWith("b ") ? held.slice(2) : null;
  // With a blob lit on the whole page, its bundles are drawn link by link.
  const open = onWhole && lit && !heldDot && blobs.has(lit) ? lit : null;
  const lines = page.lines.filter((l) => (l.kind !== "folder" || folderLines) && (l.kind !== "bundle" || (l.a !== open && l.b !== open)));
  /** A link of the open group, drawn from note to note. */
  const ofOpen = (a: string, b: string) => !!open && (page.standIn.get(a) === open || page.standIn.get(b) === open);
  // The dot in the hand pulls what is linked to it, and that pulls its own links (graphMotion): each of those
  // links that no line shows note to note (inside a thick line, or ending at a blob) is drawn while it is held.
  const near = new Set(heldDot ? [heldDot, ...page.ties.flatMap(([a, b]) => a === heldDot ? [b] : b === heldDot ? [a] : [])] : []);
  const noteToNote = new Set(lines.filter((l) => l.kind === "link" || l.kind === "cross").flatMap((l) => [`${l.a} ${l.b}`, `${l.b} ${l.a}`]));
  const pulled = page.ties.filter(([a, b]) => (near.has(a) || near.has(b)) && !noteToNote.has(`${a} ${b}`));
  const neighbours = new Set(lit && !open && (dots.has(lit) || blobs.has(lit)) ? [lit] : []);
  if (neighbours.size) for (const l of page.lines) {
    if (l.a === lit) neighbours.add(l.b);
    if (l.b === lit) neighbours.add(l.a);
  }
  if (neighbours.size) for (const id of near) neighbours.add(id);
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
  /** The dot in the hand is named wherever it is. */
  const inHand = heldDot ? page.dots.filter((d) => d.id === heldDot) : [];
  /** The others whose name is written. */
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
    for (const b of page.blobs) taken.block({ x: b.x * z, y: (b.y + b.r) * z, w: b.box.w * z, h: px * (0.2 + LINE_EMS * b.lines.length) });
    for (const d of page.dots) taken.block({ x: d.x * z, y: (d.y - d.r) * z, w: 2 * d.r * z, h: 2 * d.r * z });
    // Two groups close together show little of their line: no name goes over that.
    for (const l of page.lines) {
      const a = l.kind === "bundle" && blobs.get(l.a), b = l.kind === "bundle" && blobs.get(l.b);
      if (!a || !b) continue;
      const [from, , to] = bent(a, b, BUNDLE_BEND, a.r, b.r);
      const [w, h] = [Math.abs(to.x - from.x), Math.abs(to.y - from.y)];
      if (Math.hypot(w, h) < 2 * SEEN_LINE) taken.block({ x: (from.x + to.x) / 2 * z, y: Math.min(from.y, to.y) * z - 2, w: w * z + 4, h: h * z + 4 });
    }
    const dotsIn = new Map<string, number>();
    for (const d of page.dots) dotsIn.set(page.standIn.get(d.id)!, (dotsIn.get(page.standIn.get(d.id)!) ?? 0) + 1);
    for (const d of [...page.dots].filter((x) => x.links > 0).sort((a, b) => b.links - a.links)) {
      const group = page.standIn.get(d.id)!;
      // A folder's own note alone in its group: the folder's name under it is that name.
      if (d.id === group && dotsIn.get(group) === 1) continue;
      if ((inside.get(group) ?? 0) >= NAMES_PER_BLOB) continue;
      const at = nameCentre(d, z, small);
      if (!onScreen(at, textWidth(d.name, small)) || !taken.tryPlace({ x: at.x * z, y: at.y * z - small * 0.7, w: textWidth(d.name, small), h: small * 1.4 })) continue;
      inside.set(group, (inside.get(group) ?? 0) + 1);
      if (d.id !== heldDot) written.push(d);
    }
  }

  const dotShape = (d: Page["dots"][number]) => {
    const r = d.r * dotScale;
    const tone = `workspace-graph-dot is-linked${d.tag ? " is-tag" : ""}${d.id === selected ? " is-open" : ""}${d.id === lit && d.id !== heldBlob ? " is-lit" : ""}${!onWhole && dim(d.id) ? " is-dim" : ""}`;
    return d.tag
      ? <path key={d.id} className={tone} data-dot={d.id} {...follow(`dot ${d.id}`, [dotBody(d.id)], () => ({ d: diamond(dotAt(d).x, dotAt(d).y, r) }))} />
      : <circle key={d.id} className={tone} data-dot={d.id} r={d.id === selected ? r + 2 / z : r}
        {...follow(`dot ${d.id}`, [dotBody(d.id)], () => ({ cx: dotAt(d).x, cy: dotAt(d).y }))} />;
  };
  const nameShape = (d: Page["dots"][number]) => {
    const size = onWhole ? px * 0.85 : px;
    return (
      <text key={d.id} className={`workspace-graph-name${dim(d.id) && !onWhole ? " is-dim" : ""}`} data-name={d.id}
        fontSize={onWhole ? size / z : undefined} strokeWidth={4 / z}
        {...follow(`label ${d.id}`, [dotBody(d.id)], () => ({ ...inScreen(nameCentre({ ...d, ...dotAt(d) }, z, size), textWidth(d.name, size)) }))}>{d.name}</text>
    );
  };

  return (
    <g transform={`translate(${view.x} ${view.y}) scale(${z})`} fontSize={px / z}>
      {page.blobs.map((b) => (
        <circle key={b.id} className={`workspace-graph-blob${b.id === lit && !heldDot ? " is-lit" : ""}`} data-blob={b.id} r={b.r}
          {...follow(`blob ${b.id}`, [blobBody(b.id)], () => ({ cx: blobAt(b).x, cy: blobAt(b).y }))} />
      ))}
      {lines.map((l) => {
        if (l.kind === "bundle") {
          const a = blobs.get(l.a), b = blobs.get(l.b);
          return a && b ? <path key={`b ${l.a} ${l.b}`} className="workspace-graph-line is-bundle" data-line="bundle"
            {...path(`b ${l.a} ${l.b}`, blobEnd(a), blobEnd(b), BUNDLE_BEND)} strokeWidth={Math.min(4, 0.8 + Math.log2(l.count!))} /> : null;
        }
        const a = ends.get(l.a), b = ends.get(l.b);
        if (!a || !b) return null;
        const on = l.kind === "cross" ? lit === l.a || lit === l.b || ofOpen(l.a, l.b) : lit === l.a || lit === l.b;
        const dimmed = l.kind === "cross" ? !on && !!(open || neighbours.size) : !on && neighbours.size > 0;
        return <path key={`${l.kind} ${l.a} ${l.b}`} data-line={l.kind}
          className={`workspace-graph-line is-${l.kind}${on ? " is-lit" : ""}${dimmed ? " is-dim" : ""}`}
          {...path(`${l.kind} ${l.a} ${l.b}`, a, b, l.kind === "folder" ? 0.25 : l.kind === "cross" ? BUNDLE_BEND : 0.1)} />;
      })}
      {page.pairs.filter(([a, b]) => ofOpen(a, b) && !lines.some((l) => l.kind === "cross" && l.a === a && l.b === b)).map(([a, b]) => {
        const from = dots.get(a), to = dots.get(b);
        return from && to ? <path key={`f ${a} ${b}`} data-line="fanned" className="workspace-graph-line is-link is-lit"
          {...path(`f ${a} ${b}`, from, to, BUNDLE_BEND)} /> : null;
      })}
      {pulled.map(([a, b]) => {
        const from = dots.get(a), to = dots.get(b);
        return from && to ? <path key={`p ${a} ${b}`} data-line="pulled"
          className={`workspace-graph-line is-link${a === heldDot || b === heldDot ? " is-lit" : ""}`}
          {...path(`p ${a} ${b}`, from, to, BUNDLE_BEND)} /> : null;
      })}
      {page.dots.filter((d) => d.id !== heldDot && isDrawn(page, onWhole, d)).map(dotShape)}
      {page.blobs.map((b) => (
        <text key={b.id} className="workspace-graph-name is-folder" strokeWidth={4 / z}>
          {b.lines.map((line, i) => (
            <tspan key={i} {...follow(`name ${b.id} ${i}`, [blobBody(b.id)], () => ({ x: blobAt(b).x, y: blobAt(b).y + b.r + (px * (0.8 + i * LINE_EMS)) / z }))}>{line}</tspan>
          ))}
        </text>
      ))}
      {page.portals.map((p) => (
        <g key={p.id}>
          <circle className={`workspace-graph-portal${p.id === lit ? " is-lit" : ""}`} data-portal={p.id} cx={p.x} cy={p.y} r={p.r * dotScale} />
          <text className="workspace-graph-count" x={p.x} y={p.y} fontSize={(px * 0.85) / z}>{p.count}</text>
          <text className="workspace-graph-name is-folder" strokeWidth={4 / z}>
            {p.lines.map((line, i) => <tspan key={i} x={p.x} y={nameAt(p).y + (i * px * LINE_EMS) / z}>{line}</tspan>)}
          </text>
        </g>
      ))}
      {written.filter((d) => d.id !== heldDot).map(nameShape)}
      {/* Last, so that nothing covers what is in the hand. */}
      {inHand.map((d) => <g key={`held ${d.id}`}>{dotShape(d)}{nameShape(d)}</g>)}
    </g>
  );
}
