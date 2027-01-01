import { describe, expect, it } from "vitest";
import { PROPS_SEED } from "../../test/helpers/propsConfig";
import { groupHomes, inDisc, type Place } from "./graphHomes";

function random(seed: number) {
  let s = (seed % 2147483646) + 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const SEEDS = [1, 7, 42, 1234, PROPS_SEED % 1_000_000];

function group(seed: number) {
  const rand = random(seed);
  const ids = Array.from({ length: 2 + Math.floor(rand() * 40) }, (_, i) => `n${i}`);
  const links = ids.slice(1).filter(() => rand() < 0.8).map((id, i) => [id, ids[Math.floor(rand() * (i + 1))]] as const);
  return { ids, links };
}

describe("where a group's points stand", () => {
  it("is the same for the same input, stays inside the group, and stays put when remembered", () => {
    for (const seed of SEEDS) {
      const { ids, links } = group(seed);
      const first = groupHomes(ids, links);
      expect(groupHomes(ids, links), `seed ${seed}`).toEqual(first);
      for (const p of inDisc(first).values()) expect(Math.hypot(p.x, p.y), `seed ${seed}`).toBeLessThanOrEqual(1 + 1e-9);
      expect(groupHomes(ids, links, Object.fromEntries(first)), `seed ${seed}`).toEqual(first);
    }
  });

  it("moves only the notes whose links changed, and a new one", () => {
    for (const seed of SEEDS) {
      const { ids, links } = group(seed);
      const first = groupHomes(ids, links);
      const grown = groupHomes([...ids, "new"], [...links, ["new", ids[0]]], Object.fromEntries(first) as Record<string, Place>);
      for (const id of ids.slice(1)) expect(grown.get(id), `seed ${seed} ${id}`).toEqual(first.get(id));
      expect(grown.get("new")!.every(Number.isFinite), `seed ${seed}`).toBe(true);
    }
  });

  it("puts linked notes nearer each other than the rest", () => {
    const ids = Array.from({ length: 30 }, (_, i) => `n${i}`);
    const links = Array.from({ length: 15 }, (_, i) => [ids[i], ids[29 - i]] as const);
    const at = groupHomes(ids, links);
    const apart = (a: string, b: string) => Math.hypot(at.get(a)![0] - at.get(b)![0], at.get(a)![1] - at.get(b)![1]);
    const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
    const linked = mean(links.map(([a, b]) => apart(a, b)));
    const all = mean(ids.flatMap((a, i) => ids.slice(i + 1).map((b) => apart(a, b))));
    expect(linked).toBeLessThan(all * 0.6);
  });
});
