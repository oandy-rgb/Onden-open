import { describe, expect, it } from "vitest";
import { PROPS_SEED } from "../../test/helpers/propsConfig";
import { createMotion, type Body } from "./graphMotion";

function random(seed: number) {
  let s = (seed % 2147483646) + 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const SEEDS = [1, 7, 42, 1234, PROPS_SEED % 1_000_000];

/** A clock stepped by hand: `run` runs what is waiting, up to `most` frames. */
function clock() {
  let waiting: (() => void) | null = null;
  return {
    schedule: (step: () => void) => {
      waiting = step;
      return () => { if (waiting === step) waiting = null; };
    },
    run(most = 1000) {
      let frames = 0;
      for (; waiting && frames < most; frames++) {
        const step: () => void = waiting;
        waiting = null;
        step();
      }
      return frames;
    },
    get busy() { return !!waiting; },
  };
}

/** Groups of points scattered inside them, with links within and across. */
function picture(seed: number) {
  const rand = random(seed);
  const bodies: Body[] = [];
  const links: [string, string][] = [];
  const dots: string[] = [];
  const groups = 2 + Math.floor(rand() * 5);
  for (let g = 0; g < groups; g++) {
    const x = rand() * 800, y = rand() * 600;
    bodies.push({ id: `g${g}`, x, y, r: 40, group: true });
    for (let i = 1 + Math.floor(rand() * 12); i > 0; i--) {
      const id = `d${dots.length}`;
      bodies.push({ id, x: x + rand() * 60 - 30, y: y + rand() * 60 - 30, r: 4, parent: `g${g}` });
      if (dots.length && rand() < 0.8) links.push([id, dots[Math.floor(rand() * dots.length)]]);
      dots.push(id);
    }
  }
  return { bodies, links, dots, rand };
}

const make = (seed: number, still = false) => {
  const p = picture(seed);
  const time = clock();
  const motion = createMotion(p.bodies, p.links, { still: () => still, onFrame: () => {}, schedule: time.schedule });
  return { ...p, time, motion };
};

describe("how the graph moves", () => {
  it("brings everything home and stops, whatever was grabbed, moved and let go", () => {
    for (const seed of SEEDS) {
      for (const still of [false, true]) {
        const { bodies, motion, time, rand } = make(seed, still);
        motion.open();
        for (let act = 0; act < 60; act++) {
          const what = Math.floor(rand() * 5);
          const pick = bodies[Math.floor(rand() * bodies.length)];
          const where = { x: rand() * 900 - 50, y: rand() * 700 - 50 };
          if (what === 0) motion.grab(pick.id, where);
          else if (what === 1) motion.move(where);
          else if (what === 2) motion.release();
          else if (what === 3) time.run(Math.floor(rand() * 30));
          else if (act % 7 === 0) motion.open();
          for (const b of bodies) expect(Number.isFinite(motion.at(b.id)!.x + motion.at(b.id)!.y), `seed ${seed} act ${act}`).toBe(true);
        }
        motion.release();
        expect(time.run(), `seed ${seed}`).toBeLessThan(1000);
        expect(time.busy, `seed ${seed}`).toBe(false);
        for (const b of bodies) {
          const at = motion.at(b.id)!;
          expect(Math.hypot(at.x - b.x, at.y - b.y), `seed ${seed} still ${still} ${b.id}`).toBeLessThan(0.5);
        }
      }
    }
  });

  it("draws what is linked after a dragged point, and springs back when let go", () => {
    const time = clock();
    const motion = createMotion(
      [{ id: "a", x: 0, y: 0, r: 4 }, { id: "b", x: 30, y: 0, r: 4 }, { id: "c", x: 0, y: 200, r: 4 }],
      [["a", "b"]], { still: () => false, onFrame: () => {}, schedule: time.schedule });
    motion.grab("a", { x: 0, y: 0 });
    motion.move({ x: -200, y: 0 });
    time.run(60);
    expect(motion.at("a")!.x).toBe(-200);
    expect(motion.at("b")!.x).toBeLessThan(0);
    expect(motion.at("c")).toMatchObject({ x: 0, y: 200 });
    motion.release();
    time.run(3);
    // On its way, not there at once.
    expect(motion.at("a")!.x).toBeLessThan(-1);
    time.run();
    expect(motion.at("a")).toMatchObject({ x: 0, y: 0 });
  });

  it("carries a group's points with it and makes the groups it meets give way", () => {
    const time = clock();
    const motion = createMotion(
      [{ id: "g", x: 0, y: 0, r: 40, group: true }, { id: "n", x: 10, y: 0, r: 4, parent: "g" }, { id: "h", x: 200, y: 0, r: 40, group: true }, { id: "m", x: 190, y: 0, r: 4, parent: "h" }],
      [], { still: () => false, onFrame: () => {}, schedule: time.schedule });
    motion.grab("g", { x: 0, y: 0 });
    motion.move({ x: 170, y: 0 });
    time.run(120);
    expect(motion.at("n")!.x).toBeCloseTo(180, 0);
    expect(motion.at("h")!.x).toBeGreaterThan(230);
    expect(motion.at("m")!.x).toBeGreaterThan(210);
  });

  it("follows the hand and is home at once when motion is reduced, with nothing scheduled", () => {
    const time = clock();
    const motion = createMotion([{ id: "a", x: 0, y: 0, r: 4 }, { id: "b", x: 30, y: 0, r: 4 }], [["a", "b"]],
      { still: () => true, onFrame: () => {}, schedule: time.schedule });
    motion.open();
    motion.grab("a", { x: 0, y: 0 });
    motion.move({ x: 50, y: 50 });
    expect(motion.at("a")).toMatchObject({ x: 50, y: 50 });
    expect(motion.at("b")).toMatchObject({ x: 30, y: 0 });
    motion.release();
    expect(motion.at("a")).toMatchObject({ x: 0, y: 0 });
    expect(time.busy).toBe(false);
  });
});
