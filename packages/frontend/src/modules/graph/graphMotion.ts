// How the graph moves. Everything has a home; a hand can take one thing away from it, what is linked to it
// follows, and on letting go everything springs back. Nothing is left running once it is at rest.

import { forceCollide, forceLink, forceSimulation, type Simulation } from "d3-force";
import type { Spot } from "./graphLayout";

/** `x`, `y` is its home. A body with a `parent` keeps its place beside the parent, and goes with it. A `group`
 *  is one that can have such children: carried, it pushes the other groups out of its way. */
export type Body = { id: string; x: number; y: number; r: number; parent?: string; group?: boolean };

/** What the hand holds: taken at `from`, now at `to`. */
export type Holding = { id: string; from: Spot; to: Spot };

export type Motion = {
  /** Where `id` is now; undefined for what is not a body. */
  at(id: string): Spot | undefined;
  /** Spread the children out from their parents to their homes. */
  open(): void;
  /** Take hold of `id` at `from`; false when there is no such body. */
  grab(id: string, from: Spot): boolean;
  move(to: Spot): void;
  release(): void;
  /** What a motion that replaces this one has to go on with. */
  holding(): Holding | null;
  opening(): boolean;
  /** Everything home at once, nothing scheduled. */
  rest(): void;
};

type Options = {
  /** 「減少動態」: what is held follows the hand, and on letting go it is home. */
  still: () => boolean;
  /** Called after positions changed, with the ids that did. */
  onFrame: (moved: ReadonlySet<string>) => void;
  /** Runs `step` before the next frame and returns its cancel. */
  schedule?: (step: () => void) => () => void;
};

/** `sx`, `sy`: where it was last announced. */
type Node = Body & { hx: number; hy: number; sx: number; sy: number; vx: number; vy: number; fx?: number; fy?: number };

const nextFrame = (step: () => void) => {
  const id = requestAnimationFrame(step);
  return () => cancelAnimationFrame(id);
};

/** Share of the way home a body is pushed each frame, and how much of its speed it loses. */
const HOME = 0.11;
const FRICTION = 0.32;
const LINK = 0.5;
/** Share of its parent's step a child takes along with it. */
const CARRY = 0.92;
/** Links are followed this far from what is held: the rest of the picture is not disturbed. */
const HOPS = 2;
/** Nearer than this to home (and slower), a body is there. */
const NEAR = 0.15;
/** Frames after which everything is put home, however it is still swinging. */
const OPENING_FRAMES = 60;
const LETTING_GO_FRAMES = 180;
const GAP = 8;
/** A body that has gone less than this since it was last drawn is not drawn again: nothing to see, and with a
 *  thousand points the elements rewritten are what a frame costs. */
const SEEN = 0.4;

export function createMotion(bodies: readonly Body[], links: readonly (readonly [string, string])[], options: Options): Motion {
  const schedule = options.schedule ?? nextFrame;
  const nodes = new Map<string, Node>(bodies.map((b) => [b.id, { ...b, hx: b.x, hy: b.y, sx: b.x, sy: b.y, vx: 0, vy: 0 }]));
  const children = new Map<string, Node[]>();
  for (const node of nodes.values()) {
    if (!node.parent) continue;
    const list = children.get(node.parent);
    if (list) list.push(node);
    else children.set(node.parent, [node]);
  }
  const groups = [...nodes.values()].filter((n) => n.group);
  const linked = new Map<string, string[]>();
  for (const [a, b] of links) {
    if (!nodes.has(a) || !nodes.has(b)) continue;
    for (const [from, to] of [[a, b], [b, a]]) {
      const list = linked.get(from);
      if (list) list.push(to);
      else linked.set(from, [to]);
    }
  }

  let active: Node[] = [];
  let heldNode: Node | null = null;
  let offset = { x: 0, y: 0 };
  let sim: Simulation<Node, undefined> | null = null;
  let cancel: (() => void) | null = null;
  let left = 0;
  let hand: Holding | null = null;
  let spreading = false;

  const announce = (list: readonly Node[]) => {
    for (const n of list) { n.sx = n.x; n.sy = n.y; }
    options.onFrame(new Set(list.map((n) => n.id)));
  };
  const halt = () => {
    cancel?.();
    cancel = null;
    sim = null;
  };
  const home = (list: readonly Node[]) => {
    for (const n of list) Object.assign(n, { x: n.hx, y: n.hy, vx: 0, vy: 0, fx: undefined, fy: undefined });
  };
  const rest = () => {
    halt();
    heldNode = null;
    hand = null;
    spreading = false;
    const was = active;
    active = [];
    home(was);
    if (was.length) announce(was);
  };

  const step = () => {
    cancel = null;
    const before = new Map(active.map((n) => [n, { x: n.x, y: n.y }]));
    // Each is pulled to its own home; a child's home goes where its parent is.
    for (const n of active) {
      if (n === heldNode) continue;
      const parent = n.parent ? nodes.get(n.parent) : undefined;
      const tx = parent ? parent.x + n.hx - parent.hx : n.hx;
      const ty = parent ? parent.y + n.hy - parent.hy : n.hy;
      n.vx += (tx - n.x) * HOME;
      n.vy += (ty - n.y) * HOME;
    }
    // A group that is carried pushes the other groups out of its way; each joins what moves when first met.
    if (heldNode?.group) {
      for (const other of groups) {
        if (other === heldNode) continue;
        const dx = other.x - heldNode.x, dy = other.y - heldNode.y;
        const apart = Math.hypot(dx, dy) || 1;
        const need = heldNode.r + other.r + GAP - apart;
        if (need <= 0) continue;
        if (!before.has(other)) {
          for (const n of [other, ...children.get(other.id) ?? []]) {
            active.push(n);
            before.set(n, { x: n.x, y: n.y });
          }
        }
        other.vx += dx / apart * need * HOME * 2;
        other.vy += dy / apart * need * HOME * 2;
      }
    }
    if (sim) sim.tick();
    else for (const n of active) {
      // As in d3: a body with `fx`, `fy` is where they say.
      if (n.fx !== undefined) Object.assign(n, { x: n.fx, y: n.fy, vx: 0, vy: 0 });
      else {
        n.x += (n.vx *= 1 - FRICTION);
        n.y += (n.vy *= 1 - FRICTION);
      }
    }
    for (const [n, was] of before) {
      const dx = n.x - was.x, dy = n.y - was.y;
      if (!dx && !dy) continue;
      for (const child of children.get(n.id) ?? []) {
        if (child === heldNode || !before.has(child)) continue;
        child.x += dx * CARRY;
        child.y += dy * CARRY;
      }
    }
    const arrived = !heldNode && (--left <= 0
      || active.every((n) => Math.abs(n.x - n.hx) < NEAR && Math.abs(n.y - n.hy) < NEAR && Math.abs(n.vx) < NEAR && Math.abs(n.vy) < NEAR));
    if (arrived) return rest();
    announce(active.filter((n) => Math.abs(n.x - n.sx) > SEEN || Math.abs(n.y - n.sy) > SEEN));
    cancel = schedule(step);
  };
  const run = () => {
    cancel ??= schedule(step);
  };

  return {
    at: (id) => nodes.get(id),
    open() {
      rest();
      if (options.still()) return;
      active = [...nodes.values()];
      for (const n of active) {
        const parent = n.parent ? nodes.get(n.parent) : undefined;
        if (!parent) continue;
        n.x = parent.hx + (n.hx - parent.hx) * 0.5;
        n.y = parent.hy + (n.hy - parent.hy) * 0.5;
      }
      left = OPENING_FRAMES;
      spreading = true;
      announce(active);
      run();
    },
    grab(id, from) {
      const node = nodes.get(id);
      if (!node) return false;
      // What is still on its way home goes on from where it is.
      halt();
      spreading = false;
      if (heldNode) heldNode.fx = heldNode.fy = undefined;
      heldNode = node;
      hand = { id, from, to: from };
      offset = { x: node.x - from.x, y: node.y - from.y };
      const taken = new Set<Node>([node, ...children.get(id) ?? []]);
      // A dragged point draws what is linked to it a little way; a group is carried as it is.
      let edge = node.group ? [] : [node];
      for (let hop = 0; hop < HOPS; hop++) {
        edge = edge.flatMap((n) => (linked.get(n.id) ?? []).map((other) => nodes.get(other)!)).filter((n) => !taken.has(n));
        for (const n of edge) taken.add(n);
      }
      for (const n of active) taken.add(n);
      active = [...taken];
      if (options.still()) return true;
      if (node.group) {
        // Its place is the hand's; there are no links to work out.
        run();
        return true;
      }
      node.fx = node.x;
      node.fy = node.y;
      const pairs = links.flatMap(([a, b]) => {
        const source = nodes.get(a), target = nodes.get(b);
        return source && target && taken.has(source) && taken.has(target) ? [{ source, target }] : [];
      });
      // At the homes' own distance a link pushes nothing, so everything can come all the way back.
      const length = new Map(pairs.map((p) => [p, Math.hypot(p.source.hx - p.target.hx, p.source.hy - p.target.hy)]));
      const degree = new Map<Node, number>();
      for (const p of pairs) for (const n of [p.source, p.target]) degree.set(n, (degree.get(n) ?? 0) + 1);
      sim = forceSimulation(active)
        .force("link", forceLink<Node, (typeof pairs)[number]>(pairs).distance((p) => length.get(p)!)
          .strength((p) => LINK / Math.min(degree.get(p.source)!, degree.get(p.target)!)))
        // Points give way to what is dragged through them.
        .force("hit", forceCollide<Node>((n) => n === heldNode ? n.r + 2 : 0))
        .velocityDecay(FRICTION)
        .alphaDecay(0)
        .alpha(0.5)
        .stop();
      // The simulation keeps the places and speeds the nodes have.
      run();
      return true;
    },
    move(to) {
      const node = heldNode;
      if (!node || !hand) return;
      hand = { ...hand, to };
      const x = to.x + offset.x, y = to.y + offset.y;
      if (!options.still()) {
        node.fx = x;
        node.fy = y;
        run();
        return;
      }
      const dx = x - node.x, dy = y - node.y;
      const carried = [node, ...children.get(node.id) ?? []];
      for (const n of carried) {
        n.x += dx;
        n.y += dy;
      }
      announce(carried);
    },
    release() {
      if (!heldNode) return;
      if (options.still()) return rest();
      heldNode.fx = heldNode.fy = undefined;
      heldNode = null;
      hand = null;
      left = LETTING_GO_FRAMES;
      run();
    },
    holding: () => hand,
    opening: () => spreading,
    rest,
  };
}
