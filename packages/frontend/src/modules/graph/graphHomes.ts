// Where the points of one group stand among themselves: notes with links between them pull together.
// Pure: no random numbers (d3-force seeds its own) and no clock, so the same input gives the same places.

import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import type { Spot } from "./graphLayout";

const GOLDEN = 2.39996;
const TICKS = 160;

/** A point's place in its group's own units (about one unit between neighbours), and how many links it had
 *  there: kept so that a point whose links have not changed stays where it is. */
export type Place = [number, number, number];

export function groupHomes(
  ids: readonly string[], links: readonly (readonly [string, string])[], was: Readonly<Record<string, Place>> = {},
): Map<string, Place> {
  const steps = homeSteps(ids, links, was);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

/** The links of one group, and how many of them each of its points has. */
function linksWithin(ids: readonly string[], links: readonly (readonly [string, string])[]) {
  const degree = new Map<string, number>(ids.map((id) => [id, 0]));
  const within = links.filter(([a, b]) => a !== b && degree.has(a) && degree.has(b));
  for (const pair of within) for (const id of pair) degree.set(id, degree.get(id)! + 1);
  return { degree, within };
}

/** Whether every point already has its place, so that there is nothing to work out. */
export function allPlaced(
  ids: readonly string[], links: readonly (readonly [string, string])[], was: Readonly<Record<string, Place>>,
): boolean {
  const { degree } = linksWithin(ids, links);
  return ids.every((id) => was[id]?.[2] === degree.get(id));
}

/** `groupHomes` a step at a time, for a group large enough to hold the screen up. */
export function* homeSteps(
  ids: readonly string[], links: readonly (readonly [string, string])[], was: Readonly<Record<string, Place>> = {},
): Generator<undefined, Map<string, Place>> {
  const { degree, within } = linksWithin(ids, links);
  const nodes = ids.map((id, i) => {
    const old = was[id];
    if (old) return { id, x: old[0], y: old[1], ...(old[2] === degree.get(id) ? { fx: old[0], fy: old[1] } : {}) };
    // A new point starts beside what it links to that already has a place.
    const beside = within.flatMap(([a, b]) => a === id && was[b] ? [was[b]] : b === id && was[a] ? [was[a]] : []);
    const spin = { x: Math.cos(i * GOLDEN), y: Math.sin(i * GOLDEN) };
    if (beside.length) {
      return {
        id, x: beside.reduce((sum, p) => sum + p[0], 0) / beside.length + spin.x,
        y: beside.reduce((sum, p) => sum + p[1], 0) / beside.length + spin.y,
      };
    }
    return { id, x: spin.x * Math.sqrt(i + 0.5), y: spin.y * Math.sqrt(i + 0.5) };
  });
  if (nodes.some((n) => n.fx === undefined)) {
    const simulation = forceSimulation(nodes)
      .force("link", forceLink<(typeof nodes)[number], { source: string; target: string }>(within.map(([source, target]) => ({ source, target })))
        .id((n) => n.id).distance(1.1))
      .force("charge", forceManyBody().strength(-0.35).distanceMax(6))
      .force("hit", forceCollide(0.6))
      .force("x", forceX(0).strength(0.07))
      .force("y", forceY(0).strength(0.07))
      .stop();
    for (let i = 0; i < TICKS; i++) {
      simulation.tick();
      yield;
    }
  }
  return new Map(nodes.map((n) => [n.id, [n.x, n.y, degree.get(n.id)!]]));
}

/** The places as shares of the group's radius: none is further than 1 from the middle. A group with room to
 *  spare keeps its own spacing, so one more point does not move the others. */
export function inDisc(places: ReadonlyMap<string, Place>): Map<string, Spot> {
  const far = Math.max(Math.sqrt(places.size), ...[...places.values()].map(([x, y]) => Math.hypot(x, y)));
  return new Map([...places].map(([id, [x, y]]) => [id, { x: x / far, y: y / far }]));
}
