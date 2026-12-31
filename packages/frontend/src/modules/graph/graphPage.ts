// One page of the workspace graph as a picture: which blobs, points, names and lines, and where.
// Pure: the same notes, links, screen and memory give the same page (WorkspaceGraph.tsx draws it).

import { levelOf, MORE_GROUP, standIns, type Tree } from "./graphGroups";
import {
  assignSlots, fitText, layoutBlobs, overlaps, packBoxes, scaleMemory, dotOffset, numberSpan, textWidth,
  type Area, type Blob, type BlobMemory, type Box, type Item, type Spot,
} from "./graphLayout";

/** A link between two drawn notes, or a tag on a note (`tag`: source is the note). */
export type Link = { source: string; target: string; tag?: boolean };

/** The places of one page, always as laid out for the screen in `area`: a screen of another size draws
 *  from them and does not write back what it drew. */
export type PageMemory = {
  /** The screen the places below were made on. */
  area?: Area;
  blobs?: BlobMemory;
  points?: Record<string, [number, number]>;
  /** Keyed by blob (or none, for the page's own points) and note. */
  slots?: Record<string, number>;
};

type GraphPageInput = {
  tree: Tree;
  links: readonly Link[];
  nameOf: (id: string) => string;
  /** Null is the whole; else a folder or LOOSE_GROUP. */
  key: string | null;
  /** The blobs of `key` that its MORE_GROUP blob holds, when this is that blob's page. */
  only?: readonly string[];
  /** The notes to show (「只看標籤」); all when absent. Nothing moves when some are left out. */
  visible?: ReadonlySet<string> | null;
  area: Area;
  /** The size names are written at. */
  px: number;
  memory?: PageMemory;
  /** Keep the strip at the foot clear on the whole page too (a folder's page always does): on a phone
   *  what was tapped is named there. */
  keepFoot?: boolean;
};

type PageBlob = Spot & { id: string; r: number; name: string; box: Box; noteIds: string[] };
/** A folder somewhere else that this page's notes link to; `count` is how many links. MORE_GROUP stands for
 *  the folders past the limit. */
type Portal = Spot & { id: string; r: number; name: string; box: Box; count: number };
/** `own`: one of this page's points (not a note inside a blob). */
type Dot = Spot & { id: string; r: number; links: number; tag?: boolean; own?: boolean; name: string };
export type Name = { id: string; box: Box };
export type Line = { a: string; b: string; kind: "link" | "tag" | "folder" | "bundle"; count?: number };

export type Page = {
  blobs: PageBlob[];
  portals: Portal[];
  dots: Dot[];
  /** Names with a place of their own: these never cover one another, a blob or a portal. */
  names: Name[];
  lines: Line[];
  /** The links behind the bundles, note by note. */
  pairs: [string, string][];
  /** Every note of the page that is shown, in or out of a blob. */
  notes: string[];
  /** The blob or point each note of the page stands behind. */
  standIn: ReadonlyMap<string, string>;
  memory: PageMemory;
  /** Distance between the points of a blob, and the blobs inside 「其他資料夾」, as drawn. */
  spacing: number;
  merged: string[];
  /** The remembered places could not be kept and everything was laid out again. */
  repacked: boolean;
};

/** Points that get a place for their name; the others are named where there happens to be room. */
const NAMED_MAX = 40;
const PORTAL_R = 13;
const NAME_EMS = 8;
const FOOT = 56;
const PORTALS_MAX = 8;
/** A screen with this many times the area of the remembered one may take over, if more fits on it. */
const MUCH_BIGGER = 1.25;

const dotRadius = (links: number) => (links ? Math.min(5.5, 2 + links * 0.55) : 1.6);

/** The top folder (as on the whole page) each note is in. */
function topGroups(tree: Tree): Map<string, string> {
  return standIns(levelOf(tree, null));
}

/** How many links each note has (tags do not count). */
export function linkCounts(links: readonly Link[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const l of links) {
    if (l.tag) continue;
    for (const id of [l.source, l.target]) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** A place in the middle's ellipse for point number `slot`: the same however many points there are. */
function anchorFor(slot: number, area: Area): Spot {
  const radius = Math.sqrt(((slot + 1) * 0.7548776662) % 1);
  const angle = slot * 2.39996;
  return {
    x: area.width / 2 + radius * Math.cos(angle) * (area.width / 2 - 24),
    y: (area.height - FOOT) / 2 + radius * Math.sin(angle) * ((area.height - FOOT) / 2 - 24),
  };
}

/** `memory` as it would be on a screen of this size. */
function carried(memory: PageMemory, area: Area): PageMemory {
  const was = memory.area;
  if (!was?.width || !was.height || (was.width === area.width && was.height === area.height)) return memory;
  const sx = area.width / was.width;
  const sy = area.height / was.height;
  return {
    ...memory, area,
    ...(memory.blobs ? { blobs: scaleMemory(memory.blobs, sx, sy) } : {}),
    ...(memory.points ? { points: Object.fromEntries(Object.entries(memory.points).map(([id, [x, y]]) => [id, [x * sx, y * sy]])) } : {}),
  };
}

/**
 * The page on `input.area`, and what to remember of it. The places are kept for one screen: a change in
 * what is drawn is laid out on that screen first, then carried to this one, so that adding notes in a
 * narrow pane does not shrink the picture for good. A screen much bigger than it in which more fits (a
 * first look was in a narrow window) takes over.
 */
export function drawPage(input: GraphPageInput, names: Readonly<Record<string, string>> = {}): Page {
  const { area, memory } = input;
  const base = memory?.area;
  if (!base?.width || !base.height || (base.width === area.width && base.height === area.height)) return layPage(input, names);
  const kept = layPage({ ...input, area: base }, names).memory;
  const carriedOver = layPage({ ...input, memory: kept }, names);
  if (area.width >= base.width && area.height >= base.height && area.width * area.height >= MUCH_BIGGER * base.width * base.height) {
    // Numbers within a blob stay; only the places are chosen again.
    const fresh = layPage({ ...input, memory: { slots: kept.slots } }, names);
    if (fresh.spacing > carriedOver.spacing || fresh.merged.length < carriedOver.merged.length) return fresh;
  }
  return { ...carriedOver, memory: kept };
}

/** One layout on `input.area` from the memory, carried there if it was made for another size. */
function layPage(input: GraphPageInput, names: Readonly<Record<string, string>>): Page {
  const { tree, links, nameOf, key, only, visible, area, px, keepFoot } = input;
  const memory = carried(input.memory ?? {}, area);
  const level = levelOf(tree, key, only);
  const standIn = standIns(level);
  const counts = linkCounts(links);
  const relations = links.filter((l) => !l.tag);
  const shown = (id: string) => !visible || visible.has(id);
  const onWhole = !!only || key === null;

  const slots: Record<string, number> = {};
  const numbered = (owner: string, ids: readonly string[]) => {
    const was = Object.fromEntries(ids.flatMap((id) => {
      const slot = memory.slots?.[`${owner} ${id}`];
      return slot === undefined ? [] : [[id, slot]];
    }));
    const out = assignSlots(ids, was);
    for (const [id, slot] of out) slots[`${owner} ${id}`] = slot;
    return out;
  };
  const oldestFirst = (ids: readonly string[]) => {
    const wanted = new Set(ids);
    return tree.ids.filter((id) => wanted.has(id));
  };
  const blobSlots = new Map(level.blobs.map((b) => [b.id, numbered(b.id, oldestFirst(b.noteIds))]));
  const pointSlots = numbered("", level.points);

  // Folders elsewhere that this page's notes link to, the most linked first when there is no room for all.
  const groupOf = topGroups(tree);
  const here = new Set(standIn.keys());
  const home = onWhole ? null : groupOf.get(level.points[0] ?? level.blobs[0]?.noteIds[0] ?? "");
  const outside = new Map<string, number>();
  const outsideOf = new Map<string, string>();
  if (home) {
    for (const l of relations) {
      for (const [inner, outer] of [[l.source, l.target], [l.target, l.source]]) {
        const group = groupOf.get(outer);
        if (!here.has(inner) || here.has(outer) || !group || group === home || !shown(inner) || !shown(outer)) continue;
        outside.set(group, (outside.get(group) ?? 0) + 1);
        outsideOf.set(outer, group);
      }
    }
  }
  if (outside.size > PORTALS_MAX) {
    const past = [...outside].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).filter((_, i) => i >= PORTALS_MAX - 1);
    const gone = new Set(past.map(([id]) => id));
    for (const [id] of past) outside.delete(id);
    outside.set(MORE_GROUP, past.reduce((n, [, c]) => n + c, 0));
    for (const [note, group] of outsideOf) if (gone.has(group)) outsideOf.set(note, MORE_GROUP);
  }
  const { width: w, height: h } = area;
  const edges: Spot[] = [
    { x: 0, y: 0 }, { x: w, y: h }, { x: w, y: 0 }, { x: 0, y: h },
    { x: w / 2, y: 0 }, { x: w / 2, y: h }, { x: 0, y: h / 2 }, { x: w, y: h / 2 },
  ];
  const portalIds = [...outside.keys()].sort();
  const portalNames = new Map(portalIds.map((id) => [id, fitText(names[id] ?? nameOf(id), px, NAME_EMS * px)]));
  const portalItems: Item[] = portalIds.map((id, i) => ({
    id, w: Math.max(2 * PORTAL_R, textWidth(portalNames.get(id)!, px)) + 8, h: 2 * PORTAL_R + px * 1.4 + 6, anchor: edges[i % edges.length],
  }));
  const portalPlaces = packBoxes(portalItems, { width: w, height: home ? h - FOOT : h }).at;
  const portals: Portal[] = portalItems.flatMap((item) => {
    const c = portalPlaces.get(item.id);
    return c ? [{
      id: item.id, x: c.x, y: c.y - item.h / 2 + 3 + PORTAL_R, r: PORTAL_R, name: portalNames.get(item.id)!,
      box: { ...c, w: item.w, h: item.h }, count: outside.get(item.id)!,
    }] : [];
  });

  const blobList: Blob[] = level.blobs.map((b) => ({
    id: b.id, name: names[b.id] ?? nameOf(b.id), span: numberSpan(blobSlots.get(b.id)!.values()),
  }));
  // A folder's page keeps its foot clear: what was tapped is named there.
  const foot: Box[] = home || keepFoot ? [{ x: w / 2, y: h - FOOT / 2, w, h: FOOT }] : [];
  // With nothing else in the way (the whole page has no portals), the blobs get the screen above the foot,
  // so that they are still spread over all of it.
  const blobArea = !home && keepFoot ? { width: w, height: Math.max(0, h - FOOT) } : area;
  const laid = layoutBlobs(blobList, blobArea, px, { id: MORE_GROUP, name: names[MORE_GROUP] ?? "" }, memory.blobs,
    home ? [...foot, ...portals.map((p) => p.box)] : []);
  const merged = new Set(laid.merged);
  const inMore = level.blobs.filter((b) => merged.has(b.id)).flatMap((b) => b.noteIds);
  if (merged.size) for (const id of inMore) standIn.set(id, MORE_GROUP);
  const moreSlots = merged.size ? numbered(MORE_GROUP, oldestFirst(inMore)) : null;

  const dots: Dot[] = [];
  const blobs: PageBlob[] = [...laid.at].map(([id, b]) => {
    const noteIds = id === MORE_GROUP ? inMore : level.blobs.find((x) => x.id === id)!.noteIds;
    const own = id === MORE_GROUP ? moreSlots! : blobSlots.get(id)!;
    for (const note of noteIds) {
      if (!shown(note)) continue;
      const o = dotOffset(own.get(note)!, laid.spacing);
      const n = counts.get(note) ?? 0;
      dots.push({ id: note, x: b.x + o.x, y: b.y + o.y, r: dotRadius(n), links: n, name: nameOf(note) });
    }
    return { ...b, id, noteIds: noteIds.filter(shown) };
  });

  // The page's own points (a folder's notes) and the tags they carry. A point stays where it was.
  const fixed: Box[] = [...foot, ...portals.map((p) => p.box), ...blobs.map((b) => b.box)];
  const tagsHere = key === null || only ? [] : [...new Set(links.filter((l) => l.tag && level.points.includes(l.source)).map((l) => l.target))].sort();
  const named = [...level.points]
    .filter((id) => counts.get(id))
    .sort((a, b) => counts.get(b)! - counts.get(a)! || pointSlots.get(a)! - pointSlots.get(b)!)
    .filter((_, i) => i < NAMED_MAX);
  const written = new Map([...named, ...tagsHere].map((id) =>
    [id, fitText(`${tagsHere.includes(id) ? "#" : ""}${nameOf(id)}`, px, NAME_EMS * px)]));
  const radiusFor = (id: string) => tagsHere.includes(id) ? 6 : dotRadius(counts.get(id) ?? 0);
  const anchorOf = (id: string) => anchorFor(pointSlots.get(id) ?? level.points.length + tagsHere.indexOf(id), area);
  const items: Item[] = [...written].map(([id, text]) => {
    const was = memory.points?.[id];
    const r = radiusFor(id);
    const itemH = px * 1.4 + 2 * r + 6;
    // The box hangs under its point: what is remembered is where the point was.
    const down = itemH / 2 - 3 - r;
    return {
      id, w: textWidth(text, px) + 8, h: itemH, anchor: anchorOf(id),
      ...(was ? { was: { x: was[0], y: was[1] + down } } : {}),
    };
  });
  const placed = packBoxes(items, area, fixed);
  const nameBoxes: Name[] = [];
  const spots = new Map<string, Spot>();
  for (const item of items) {
    const c = placed.at.get(item.id);
    if (!c) continue;
    spots.set(item.id, { x: c.x, y: c.y - item.h / 2 + 3 + radiusFor(item.id) });
    nameBoxes.push({ id: item.id, box: { x: c.x, y: c.y + item.h / 2 - px * 0.7 - 2, w: item.w, h: px * 1.4 } });
  }
  const covered = [...fixed, ...nameBoxes.map((n) => n.box)];
  const points: Record<string, [number, number]> = {};
  for (const id of [...level.points, ...tagsHere]) {
    let spot = spots.get(id);
    if (!spot) {
      const was = memory.points?.[id];
      const wanted = was ? { x: was[0], y: was[1] } : anchorOf(id);
      // A nameless point only steps aside from what would hide it.
      spot = [0, 1, 2, 3, 4, 5, 6, 7, 8]
        .map((i) => i === 0 ? wanted : { x: wanted.x + 24 * Math.cos(i * 0.785), y: wanted.y + 24 * Math.sin(i * 0.785) })
        .find((p) => !covered.some((box) => overlaps(box, { ...p, w: 6, h: 6 }))) ?? wanted;
    }
    points[id] = [spot.x, spot.y];
    const tag = tagsHere.includes(id);
    if (tag ? !level.points.some((n) => shown(n) && links.some((l) => l.tag && l.source === n && l.target === id)) : !shown(id)) continue;
    dots.push({ id, ...spot, r: radiusFor(id), links: counts.get(id) ?? 0, tag, own: true, name: written.get(id) ?? fitText(nameOf(id), px, NAME_EMS * px) });
  }

  // Lines: between two things that are shown. On the whole page the links from one blob to another are one line.
  const end = (id: string) => standIn.get(id) ?? outsideOf.get(id);
  const lines: Line[] = [];
  const bundles = new Map<string, Line>();
  const seen = new Set<string>();
  const pairs: [string, string][] = [];
  for (const l of links) {
    if (l.tag) {
      if (tagsHere.includes(l.target) && here.has(l.source) && shown(l.source)) lines.push({ a: standIn.get(l.source)!, b: l.target, kind: "tag" });
      continue;
    }
    const a = end(l.source);
    const b = end(l.target);
    if (!a || !b || (!here.has(l.source) && !here.has(l.target)) || !shown(l.source) || !shown(l.target)) continue;
    if (onWhole) {
      if (a === b) lines.push({ a: l.source, b: l.target, kind: "link" });
      else {
        const [from, to] = [a, b].sort();
        const bundle = bundles.get(`${from} ${to}`) ?? { a: from, b: to, kind: "bundle" as const, count: 0 };
        bundle.count!++;
        bundles.set(`${from} ${to}`, bundle);
        pairs.push([l.source, l.target]);
      }
      continue;
    }
    if (a === b || seen.has(`${a} ${b}`)) continue;
    seen.add(`${a} ${b}`);
    lines.push({ a, b, kind: "link" });
  }
  for (const [child, parent] of tree.parentOf) {
    if (!shown(child) || !shown(parent)) continue;
    const a = onWhole ? (here.has(parent) ? parent : undefined) : standIn.get(parent);
    const b = onWhole ? (here.has(child) ? child : undefined) : standIn.get(child);
    if (a && b && a !== b && (!onWhole || standIn.get(a) === standIn.get(b))) lines.push({ a, b, kind: "folder" });
  }

  const memoryNow: PageMemory = {
    area, slots,
    ...(blobList.length ? { blobs: laid.memory } : {}),
    ...(Object.keys(points).length ? { points } : {}),
  };
  return {
    repacked: laid.repacked,
    blobs, portals, dots, names: nameBoxes.filter((n) => dots.some((d) => d.id === n.id)), standIn, pairs,
    notes: (only ? level.blobs.flatMap((b) => b.noteIds) : key === null ? tree.ids : [...level.points, ...level.blobs.flatMap((b) => b.noteIds)]).filter(shown),
    lines: [...lines, ...bundles.values()],
    memory: memoryNow,
    spacing: laid.spacing,
    merged: laid.merged,
  };
}
