import type { GraphRole } from "../../lib/noteNeighborhood";
import { TAG_LINK_KIND } from "../../lib/edgeKinds";

// The 「完整關係」 layout: the centre note is pinned at the origin and its
// parent right above it; notes that link to it are pulled left, notes it
// links to right, sub-notes down, and its tags (the layer above notes) a row
// beyond the parent. Everything else is the ordinary force
// simulation (repulsion and links), so crowded groups still spread out.

/** Distance, in graph units, between the centre and the pinned or pulled groups. */
export const ROLE_DISTANCE = 130;
const ROLE_STRENGTH = 0.25;

// Tag lines are association, not structure: longer and weaker than the others,
// so notes of one tag gather near it without the tag hauling them into a ball.
const TAG_LINK_DISTANCE = 60;
const TAG_LINK_STRENGTH = 0.08;

type Pos = { x?: number; y?: number; vx?: number; vy?: number; fx?: number | null; fy?: number | null };
type IdNode = Pos & { id?: string | number };

type LinkLike = { type?: string; source?: unknown; target?: unknown };
const endId = (end: unknown) => String(typeof end === "object" && end !== null ? (end as { id?: unknown }).id : end);

/** Distance and strength for d3's link force. `base` is the length of an
 *  ordinary line (30 is d3's default). Ordinary lines keep d3's own strength,
 *  1 / the busier end's line count; tag lines get the weak, longer setting. */
export function linkTuning(links: readonly LinkLike[], base = 30) {
  const degree = new Map<string, number>();
  for (const l of links) for (const end of [endId(l.source), endId(l.target)]) degree.set(end, (degree.get(end) ?? 0) + 1);
  return {
    distance: (l: LinkLike) => l.type === TAG_LINK_KIND ? Math.max(TAG_LINK_DISTANCE, base) : base,
    strength: (l: LinkLike) => l.type === TAG_LINK_KIND
      ? TAG_LINK_STRENGTH
      : 1 / Math.max(1, Math.min(degree.get(endId(l.source)) ?? 1, degree.get(endId(l.target)) ?? 1)),
  };
}

/** Where a role pulls to; `undefined` on an axis means no pull on it. */
export const ROLE_TARGET: Record<GraphRole, { x?: number; y?: number }> = {
  parent: { x: 0, y: -ROLE_DISTANCE },
  in: { x: -ROLE_DISTANCE, y: 0 },
  out: { x: ROLE_DISTANCE, y: 0 },
  child: { x: 0, y: ROLE_DISTANCE },
  tag: { y: -ROLE_DISTANCE * 2 },
};

/** Pin the centre at the origin and the parent straight above it. */
export function pinFocusNodes<T extends IdNode>(node: T, centerId: string, roles: Record<string, GraphRole>): T {
  if (node.id === centerId) return { ...node, fx: 0, fy: 0 };
  if (node.id !== undefined && roles[String(node.id)] === "parent") return { ...node, fx: 0, fy: -ROLE_DISTANCE };
  return node;
}

/** A d3 force (usable with `d3Force(name, force)`) that nudges each node's velocity toward its role's side. */
export function roleForce(roles: Record<string, GraphRole>) {
  let nodes: IdNode[] = [];
  const force = (alpha: number) => {
    for (const n of nodes) {
      const target = n.id !== undefined ? ROLE_TARGET[roles[String(n.id)]] : undefined;
      if (!target) continue;
      if (target.x !== undefined) n.vx = (n.vx ?? 0) + (target.x - (n.x ?? 0)) * ROLE_STRENGTH * alpha;
      if (target.y !== undefined) n.vy = (n.vy ?? 0) + (target.y - (n.y ?? 0)) * ROLE_STRENGTH * alpha;
    }
  };
  force.initialize = (next: IdNode[]) => { nodes = next; };
  return force;
}

/** Room, in graph units, each unlinked note gets on a ring, along it and between rings. */
const RING_SPACING = 24;
const RING_STRENGTH = 0.12;
const RING_GAP = 50;

/**
 * Where each unlinked note sits: rings starting just clear of the linked notes, each holding as many notes as
 * fit at `RING_SPACING`, the next ring one spacing further out. One ring sized for every note would grow with
 * their count (300 notes: a radius near 1,150), and framing it would shrink the linked notes to a speck;
 * stacked rings grow only with the square root of the count.
 */
function ringSlots(linkedReach: number, count: number): { x: number; y: number }[] {
  const slots: { x: number; y: number }[] = [];
  for (let ring = 0, radius = linkedReach + RING_GAP; slots.length < count; ring++, radius += RING_SPACING) {
    const fits = Math.max(1, Math.floor((2 * Math.PI * radius) / RING_SPACING));
    const here = Math.min(fits, count - slots.length);
    // Every other ring is turned half a step so neighbours across rings do not line up.
    const turn = ring % 2 ? Math.PI / here : 0;
    for (let i = 0; i < here; i++) {
      const angle = turn + (i / here) * 2 * Math.PI;
      slots.push({ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
    }
  }
  return slots;
}

/**
 * A d3 force that places notes with no line on rings around the linked ones, each at its own spot, so they
 * are all on the picture without sitting on the connected notes or each other.
 */
export function ringForce(ids: readonly string[]) {
  const order = new Map(ids.map((id, i) => [id, i]));
  let nodes: IdNode[] = [];
  const force = (alpha: number) => {
    let reach = 0;
    for (const n of nodes) if (n.id === undefined || !order.has(String(n.id))) reach = Math.max(reach, Math.hypot(n.x ?? 0, n.y ?? 0));
    const slots = ringSlots(reach, ids.length);
    for (const n of nodes) {
      const index = n.id !== undefined ? order.get(String(n.id)) : undefined;
      if (index === undefined) continue;
      const slot = slots[index]!;
      n.vx = (n.vx ?? 0) + (slot.x - (n.x ?? 0)) * RING_STRENGTH * alpha * 3;
      n.vy = (n.vy ?? 0) + (slot.y - (n.y ?? 0)) * RING_STRENGTH * alpha * 3;
    }
  };
  force.initialize = (next: IdNode[]) => { nodes = next; };
  return force;
}

const GRAVITY_STRENGTH = 0.1;

/**
 * A d3 force pulling every point gently toward the origin. Unconnected groups otherwise repel each other
 * without limit, leaving the whole graph a few pixels wide once it is fitted to the pane.
 */
export function gravityForce() {
  let nodes: IdNode[] = [];
  const force = (alpha: number) => {
    for (const n of nodes) {
      n.vx = (n.vx ?? 0) - (n.x ?? 0) * GRAVITY_STRENGTH * alpha;
      n.vy = (n.vy ?? 0) - (n.y ?? 0) * GRAVITY_STRENGTH * alpha;
    }
  };
  force.initialize = (next: IdNode[]) => { nodes = next; };
  return force;
}
