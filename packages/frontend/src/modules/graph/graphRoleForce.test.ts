import { PROPS_SEED } from "../../test/helpers/propsConfig";
import { describe, expect, it } from "vitest";
import { fitView } from "./graphFit";
import { gravityForce, ringForce } from "./graphRoleForce";

const seed = PROPS_SEED;
const rng = (() => { let x = Math.max(1, seed % 2147483647); return () => (x = (x * 48271) % 2147483647) / 2147483647; })();

type P = { id: string; x: number; y: number; vx: number; vy: number };

/** A cluster of linked notes (held still, as the link force would roughly hold them) plus `loose` unlinked ones, run for `ticks`. */
function settle(linked: number, loose: number, ticks = 300, reach = 20 * Math.sqrt(linked)) {
  const at = (i: number, r: number): P => {
    const angle = rng() * 2 * Math.PI, d = Math.sqrt(rng()) * r;
    return { id: `n${i}`, x: Math.cos(angle) * d, y: Math.sin(angle) * d, vx: 0, vy: 0 };
  };
  const linkedNodes = Array.from({ length: linked }, (_, i) => at(i, reach));
  const looseNodes = Array.from({ length: loose }, (_, i) => at(linked + i, reach));
  const force = ringForce(looseNodes.map((n) => n.id));
  force.initialize([...linkedNodes, ...looseNodes]);
  for (let tick = 0; tick < ticks; tick++) {
    force(Math.max(0.05, 1 - tick / 200));
    for (const n of looseNodes) { n.x += n.vx; n.y += n.vy; n.vx *= 0.6; n.vy *= 0.6; }
  }
  return { linkedNodes, looseNodes };
}

describe(`unlinked notes on a ring (seed ${seed})`, () => {
  it("puts every unlinked note outside the linked ones, each with room of its own", () => {
    for (let run = 0; run < 5; run++) {
      const linked = 5 + Math.floor(rng() * 40), loose = 3 + Math.floor(rng() * 50);
      const { linkedNodes, looseNodes } = settle(linked, loose);
      const reach = Math.max(...linkedNodes.map((n) => Math.hypot(n.x, n.y)));
      for (const n of looseNodes) expect(Math.hypot(n.x, n.y)).toBeGreaterThan(reach);
      let nearest = Infinity;
      for (let i = 0; i < looseNodes.length; i++) for (let j = i + 1; j < looseNodes.length; j++) {
        nearest = Math.min(nearest, Math.hypot(looseNodes[i]!.x - looseNodes[j]!.x, looseNodes[i]!.y - looseNodes[j]!.y));
      }
      expect(nearest).toBeGreaterThan(24 / 3);
    }
  });
  it("control: before the ring has acted the unlinked notes sit among the linked ones", () => {
    const { linkedNodes, looseNodes } = settle(30, 20, 0);
    const reach = Math.max(...linkedNodes.map((n) => Math.hypot(n.x, n.y)));
    expect(looseNodes.some((n) => Math.hypot(n.x, n.y) < reach)).toBe(true);
  });
});

describe(`many unlinked notes around a linked group (seed ${seed})`, () => {
  // A wide pane and a phone, with the pane's own margins (graphFit.ts): how much of the shorter free side the
  // linked group spans once every point is framed.
  const panes = [{ width: 1204, height: 714 }, { width: 390, height: 700 }];
  const groupShare = (points: { x: number; y: number }[], groupRadius: number, pane: { width: number; height: number }) => {
    const view = fitView(points.map((p) => ({ ...p, r: 4 })), pane)!;
    const room = Math.min(pane.width - 128, pane.height - 80);
    return (2 * groupRadius * view.zoom) / room;
  };

  it("300 unlinked notes do not shrink 60 linked ones (spread 300 wide) to a speck", () => {
    const { linkedNodes, looseNodes } = settle(60, 300, 300, 300);
    const groupRadius = Math.max(...linkedNodes.map((n) => Math.hypot(n.x, n.y)));
    for (const pane of panes) expect(groupShare([...linkedNodes, ...looseNodes], groupRadius, pane)).toBeGreaterThan(0.5);
  });
  it("control: one ring long enough for all 300 (24 apart) leaves the group under a third of the pane", () => {
    const radius = (300 * 24) / (2 * Math.PI);
    const ring = Array.from({ length: 300 }, (_, i) => ({ x: Math.cos(i / 300 * 2 * Math.PI) * radius, y: Math.sin(i / 300 * 2 * Math.PI) * radius }));
    for (const pane of panes) expect(groupShare(ring, 300, pane)).toBeLessThan(0.33);
  });
});

describe("gravity", () => {
  it("pulls far points toward the origin and leaves one at the origin", () => {
    const nodes = [{ id: "far", x: 400, y: -300, vx: 0, vy: 0 }, { id: "home", x: 0, y: 0, vx: 0, vy: 0 }];
    const force = gravityForce();
    force.initialize(nodes);
    force(1);
    expect(nodes[0]!.vx).toBeLessThan(0);
    expect(nodes[0]!.vy).toBeGreaterThan(0);
    expect(nodes[1]).toMatchObject({ vx: 0, vy: 0 });
  });
});
