import { describe, expect, it } from "vitest";
import { fixedCase, PROPS_SEED } from "../../test/helpers/propsConfig";
import { buildTree, levelOf, LOOSE_GROUP, MORE_GROUP, standIns } from "./graphGroups";
import { overlaps, type Area, type Box } from "./graphLayout";
import { drawPage, type Link, type Page, type PageMemory } from "./graphPage";

type Note = Parameters<typeof buildTree>[0][number];

const SCREENS: Area[] = [{ width: 360, height: 560 }, { width: 390, height: 600 }, { width: 768, height: 920 }, { width: 1100, height: 700 }, { width: 560, height: 800 }];
const FIXED_SEEDS = [1, 2, 3, 7, 11, 42, 1234, 98866];
const FRESH_SEED = PROPS_SEED % 1_000_000;
const SEEDS = process.env.GRAPH_SWEEP ? Array.from({ length: 600 }, (_, i) => i + Number(process.env.GRAPH_SWEEP)) : [...FIXED_SEEDS, FRESH_SEED];

function random(seed: number) {
  let s = (seed % 2147483646) + 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const WORDS = ["課程", "讀書", "A very long folder name indeed", "資料結構與演算法整理", "WWWWWWWW", "x", "📚 書單", ""];

const linked = (links: readonly Link[]) => new Set(links.flatMap((l) => l.tag ? [] : [l.source, l.target]));

/** A random folder structure: `folders` top folders (some nested), loose notes, links. */
function workspace(seed: number, folders: number, perFolder: number) {
  const rand = random(seed);
  const pick = <T,>(list: readonly T[]) => list[Math.floor(rand() * list.length)];
  const notes: Note[] = [];
  const add = (parentId: string | null) => {
    const id = `n${String(notes.length).padStart(5, "0")}-${Math.floor(rand() * 1e6)}`;
    notes.push({ id, parentId, createdAt: String(notes.length).padStart(6, "0") });
    return id;
  };
  for (let f = 0; f < folders; f++) {
    const inside = [add(null)];
    const count = 1 + Math.floor(rand() * rand() * perFolder * 3);
    for (let i = 0; i < count; i++) inside.push(add(rand() < 0.8 ? inside[0] : pick(inside)));
  }
  for (let i = Math.floor(rand() * 20); i > 0; i--) add(null);
  const links: Link[] = [];
  for (let i = Math.floor(rand() * notes.length); i > 0; i--) {
    const source = pick(notes).id, target = pick(notes).id;
    if (source !== target) links.push({ source, target });
  }
  const names = new Map(notes.map((n) => [n.id, pick(WORDS)]));
  return { notes, links, nameOf: (id: string) => names.get(id) ?? "", pick };
}

const draw = (w: ReturnType<typeof workspace>, area: Area, key: string | null = null, memory?: PageMemory, only?: string[]) =>
  drawPage({ tree: buildTree(w.notes), links: w.links, nameOf: w.nameOf, key, area, px: 14, memory, only });

/** Positions to a hundredth of a pixel. */
const rounded = (value: unknown) => JSON.parse(JSON.stringify(value, (_, v: unknown) => typeof v === "number" ? Math.round(v * 100) / 100 : v)) as unknown;

/** No blob, portal or placed name covers another, and all of them are on the screen. */
function expectClear(page: Page, area: Area, seed: number) {
  const boxes: Box[] = [...page.blobs.map((b) => b.box), ...page.portals.map((p) => p.box), ...page.names.map((n) => n.box)];
  boxes.forEach((a, i) => {
    expect(a.x - a.w / 2, `seed ${seed}`).toBeGreaterThanOrEqual(0);
    expect(a.y - a.h / 2, `seed ${seed}`).toBeGreaterThanOrEqual(0);
    expect(a.x + a.w / 2, `seed ${seed}`).toBeLessThanOrEqual(area.width);
    expect(a.y + a.h / 2, `seed ${seed}`).toBeLessThanOrEqual(area.height);
    for (const b of boxes.slice(i + 1)) expect(overlaps(a, b), `seed ${seed}: ${JSON.stringify([a, b])}`).toBe(false);
  });
}

describe("the workspace graph's pages", () => {
  it("keeps blobs and names apart and on the screen, on every page", () => {
    for (const seed of SEEDS) {
      const rand = random(seed + 5);
      const w = workspace(seed, 1 + Math.floor(rand() * 14), 30);
      const tree = buildTree(w.notes);
      for (const area of SCREENS) {
        expectClear(draw(w, area), area, seed);
        for (const key of [...tree.childrenOf.keys()].slice(0, 6)) expectClear(draw(w, area, key), area, seed);
      }
    }
  }, 60_000);

  it("puts the folders there is no room for into one more blob, which has its own page", () => {
    for (const seed of [5, FRESH_SEED]) {
      const w = workspace(seed, 120, 3);
      const area = SCREENS[0];
      const page = draw(w, area);
      expectClear(page, area, seed);
      const more = page.blobs.find((b) => b.id === MORE_GROUP)!;
      expect(page.memory.blobs!.merged!.length).toBeGreaterThan(0);
      expect(page.blobs.length - 1 + page.memory.blobs!.merged!.length).toBe(levelOf(buildTree(w.notes), null).blobs.length);
      // Every linked note is a dot of exactly one blob, and no other is drawn.
      expect(page.dots.map((d) => d.id).sort()).toEqual([...linked(w.links)].sort());
      expect(more.noteIds.length).toBeGreaterThan(0);
      const inner = draw(w, area, null, undefined, page.memory.blobs!.merged);
      expectClear(inner, area, seed);
      expect(inner.blobs.length).toBeGreaterThan(1);
    }
  }, 60_000);

  it("gives every note exactly one blob on the whole page, whatever its depth", () => {
    for (const seed of SEEDS) {
      const w = workspace(seed, 8, 20);
      const level = levelOf(buildTree(w.notes), null);
      const all = level.blobs.flatMap((b) => b.noteIds);
      expect(all.sort(), `seed ${seed}`).toEqual(w.notes.map((n) => n.id).sort());
    }
  });

  it("gets through parents that go round in a ring, and a note that is its own parent", () => {
    const notes: Note[] = [
      { id: "b", parentId: "c", createdAt: "1" }, { id: "c", parentId: "a", createdAt: "2" }, { id: "a", parentId: "b", createdAt: "3" },
      { id: "d", parentId: "d", createdAt: "4" }, { id: "e", parentId: "c", createdAt: "5" },
    ];
    const tree = buildTree(notes);
    expect(tree.tops.sort()).toEqual(["a", "d"]);
    const level = levelOf(tree, null);
    expect(level.blobs.flatMap((b) => b.noteIds).sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(standIns(level).get("e")).toBe("a");
    expect(level.blobs.map((b) => b.id)).toContain(LOOSE_GROUP);
    drawPage({ tree, links: [], nameOf: (id) => id, key: "a", area: SCREENS[0], px: 14 });
  });

  it("draws the same page again from the same notes, with or without what it remembered", () => {
    for (const seed of SEEDS) {
      const w = workspace(seed, 9, 25);
      const first = draw(w, SCREENS[1]);
      expect(draw(w, SCREENS[1]), `seed ${seed}`).toEqual(first);
      // Twice over, so that nothing creeps.
      const again = draw(w, SCREENS[1], null, first.memory);
      const third = draw(w, SCREENS[1], null, again.memory);
      for (const page of [again, third]) {
        expect(rounded(page.blobs), `seed ${seed}`).toEqual(rounded(first.blobs));
        expect(rounded(page.dots), `seed ${seed}`).toEqual(rounded(first.dots));
      }
    }
  });

  it("leaves every other blob and point where it was when a note is added, deleted or linked", () => {
    // A nearly full screen may have to be laid out again; it must stay the exception.
    let tried = 0, repacked = 0;
    for (const seed of SEEDS) {
      const w = workspace(seed, 7, 25);
      for (const area of SCREENS) {
        const before = draw(w, area);
        const top = w.pick(before.blobs.filter((b) => b.id !== LOOSE_GROUP));
        const victim = w.pick(w.notes.filter((n) => n.parentId && !w.notes.some((c) => c.parentId === n.id)));
        const changes = {
          add: { ...w, notes: [...w.notes, { id: "zz-new", parentId: top.id, createdAt: "999999" }], links: [...w.links, { source: "zz-new", target: top.noteIds[0] ?? top.id }] },
          delete: { ...w, notes: w.notes.filter((n) => n.id !== victim.id), links: w.links.filter((l) => l.source !== victim.id && l.target !== victim.id) },
          link: { ...w, links: [...w.links, { source: w.pick(w.notes).id, target: w.pick(w.notes).id }] },
        };
        for (const [what, changed] of Object.entries(changes)) {
          const after = draw(changed, area, null, before.memory);
          expectClear(after, area, seed);
          tried++;
          if (after.repacked || after.memory.blobs!.spacing !== before.memory.blobs!.spacing) { repacked++; continue; }
          const moved = before.blobs.filter((old) => {
            const now = after.blobs.find((b) => b.id === old.id);
            return now && (Math.abs(now.box.x - old.box.x) > 0.01 || Math.abs(now.box.y - old.box.y) > 0.01);
          });
          // A blob may only have moved if the place it had is now taken (by the one that grew, or the screen's edge).
          for (const old of moved) {
            const now = after.blobs.find((b) => b.id === old.id)!;
            const oldPlace = { ...old.box, w: now.box.w, h: now.box.h };
            const crowded = after.blobs.some((b) => b.id !== old.id && overlaps(b.box, oldPlace))
              || old.box.x - now.box.w / 2 < 4 || old.box.y - now.box.h / 2 < 4
              || old.box.x + now.box.w / 2 > area.width - 4 || old.box.y + now.box.h / 2 > area.height - 4;
            expect(crowded, `seed ${seed} ${what} ${old.id}`).toBe(true);
          }
          // A group none of whose notes or links changed has its points exactly where they were in it.
          const inside = (page: Page, ids: readonly string[], links: readonly Link[]) => ({
            dots: page.dots.filter((d) => ids.includes(d.id)).map((d) => d.id).sort(),
            links: links.filter((l) => ids.includes(l.source) && ids.includes(l.target)).map((l) => `${l.source} ${l.target}`).sort(),
          });
          for (const old of before.blobs) {
            const now = after.blobs.find((b) => b.id === old.id);
            if (!now || JSON.stringify(inside(before, old.noteIds, w.links)) !== JSON.stringify(inside(after, now.noteIds, changed.links))) continue;
            for (const dot of before.dots.filter((d) => old.noteIds.includes(d.id))) {
              const at = after.dots.find((d) => d.id === dot.id)!;
              expect([at.x - now.x, at.y - now.y].map((v) => v / after.spacing), `seed ${seed} ${what} ${dot.id}`)
                .toEqual([expect.closeTo(0 + (dot.x - old.x) / before.spacing, 6), expect.closeTo((dot.y - old.y) / before.spacing, 6)]);
            }
          }
        }
      }
    }
    expect(repacked / tried, `${repacked} of ${tried} changes laid the page out again`).toBeLessThan(0.1);
  }, 60_000);

  it("counts links to other folders in their portal, and bundles them on the whole page", () => {
    const notes: Note[] = ["A", "a1", "a2", "B", "b1"].map((id, i) => ({
      id, createdAt: String(i), parentId: id === "a1" || id === "a2" ? "A" : id === "b1" ? "B" : null,
    }));
    const links: Link[] = [{ source: "a1", target: "b1" }, { source: "b1", target: "a2" }, { source: "a1", target: "a2" }];
    const tree = buildTree(notes);
    const whole = drawPage({ tree, links, nameOf: (id) => id, key: null, area: SCREENS[1], px: 14 });
    expect(whole.lines.filter((l) => l.kind === "cross")).toEqual([{ a: "a1", b: "b1", kind: "cross" }, { a: "b1", b: "a2", kind: "cross" }]);
    const folder = drawPage({ tree, links, nameOf: (id) => id, key: "A", area: SCREENS[1], px: 14 });
    expect(folder.portals.map((p) => [p.id, p.count])).toEqual([["B", 2]]);
    expect(folder.names.map((n) => n.id).sort()).toEqual(["a1", "a2"]);
  });

  it("keeps a folder's points where they were when a note is added to it", () => {
    for (const seed of SEEDS) {
      const w = workspace(seed, 2, 30);
      const folder = buildTree(w.notes).tops.find((id) => w.notes.some((n) => n.parentId === id))!;
      for (const area of SCREENS) {
        const before = draw(w, area, folder);
        const grown = { ...w, notes: [...w.notes, { id: "zz-new", parentId: folder, createdAt: "999999" }] };
        const after = draw(grown, area, folder, before.memory);
        for (const dot of before.dots.filter((d) => d.own)) {
          const now = after.dots.find((d) => d.id === dot.id)!;
          expect(Math.hypot(now.x - dot.x, now.y - dot.y), `seed ${seed} ${dot.id}`).toBeLessThan(0.5);
        }
      }
    }
  }, 60_000);

  it("keeps the arrangement when the pane changes width, and gets it back", () => {
    for (const seed of SEEDS) {
      const w = workspace(seed, 7, 15);
      const wide = draw(w, SCREENS[3]);
      const narrow = draw(w, SCREENS[4], null, wide.memory);
      expectClear(narrow, SCREENS[4], seed);
      expectClear(draw(w, SCREENS[3], null, narrow.memory), SCREENS[3], seed);
    }
  });

  it("comes back to the same spacing and places after the pane is narrowed and widened, by 2px or a lot, and after reopening", () => {
    const same = (page: Page, first: Page, label: string) => {
      expect(page.spacing, label).toBe(first.spacing);
      expect(rounded(page.blobs), label).toEqual(rounded(first.blobs));
      expect(rounded(page.dots), label).toEqual(rounded(first.dots));
    };
    for (const seed of SEEDS) {
      const w = workspace(seed, 7, 15);
      const wide = SCREENS[3];
      const first = draw(w, wide);
      // Wide → narrow → wide.
      const narrow = draw(w, SCREENS[4], null, first.memory);
      same(draw(w, wide, null, narrow.memory), first, `seed ${seed} narrow and back`);
      // 2px less, again and again, then back.
      let memory = first.memory;
      for (let width = wide.width - 2; width >= wide.width - 40; width -= 2) memory = draw(w, { ...wide, width }, null, memory).memory;
      same(draw(w, wide, null, memory), first, `seed ${seed} 2px steps and back`);
      // A pane 2px narrower draws at the spacing it had.
      expect(draw(w, { ...wide, width: wide.width - 2 }, null, first.memory).spacing, `seed ${seed}`).toBe(first.spacing);
      // Closed and opened again: what was stored is read back.
      const stored = JSON.parse(JSON.stringify(draw(w, SCREENS[4], null, first.memory).memory)) as PageMemory;
      same(draw(w, wide, null, stored), first, `seed ${seed} reopened`);
    }
  });

  it("keeps the spacing when notes are added while the pane is narrow, round after round", () => {
    const drawnSizes = (page: Page) => page.blobs.map((b) => [b.id, Math.round(b.r * 100) / 100]).sort();
    for (const seed of SEEDS) {
      const wide = SCREENS[3];
      const w = workspace(seed, 9, 20);
      const top = buildTree(w.notes).tops.find((id) => w.notes.some((n) => n.parentId === id))!;
      let panel = draw(w, wide).memory;
      let always = panel;
      let notes = w.notes;
      for (let round = 0; round < 4; round++) {
        for (const area of [{ width: wide.width / 2, height: wide.height }, wide]) {
          notes = [...notes, { id: `zz-${round}-${area.width}`, parentId: top, createdAt: "999999" }];
          const changed = { ...w, notes };
          const narrowed = draw(changed, area, null, panel);
          expectClear(narrowed, area, seed);
          panel = narrowed.memory;
          always = draw(changed, wide, null, always).memory;
        }
        const changed = { ...w, notes };
        const here = draw(changed, wide, null, panel);
        const there = draw(changed, wide, null, always);
        expect(drawnSizes(here), `seed ${seed} round ${round}`).toEqual(drawnSizes(there));
        expect(rounded(here.blobs), `seed ${seed} round ${round}`).toEqual(rounded(there.blobs));
      }
    }
  }, 60_000);

  it("keeps folders out of 「其他資料夾」 after a much narrower screen", () => {
    for (const seed of [5, 9]) {
      const w = workspace(seed, 90, 3);
      const wide = { width: 1140, height: 780 };
      const first = draw(w, wide);
      const narrow = draw(w, { width: 390, height: 500 }, null, first.memory);
      const back = draw(w, wide, null, narrow.memory);
      expect(rounded(back.blobs), `seed ${seed}`).toEqual(rounded(first.blobs));
    }
  }, 60_000);

  it("takes the larger spacing when the window is much bigger than the one first drawn on", () => {
    for (const seed of SEEDS) {
      const w = workspace(seed, 9, 20);
      const wide = SCREENS[3];
      const narrowFirst = draw(w, SCREENS[1]);
      const after = draw(w, wide, null, narrowFirst.memory);
      expectClear(after, wide, seed);
      expect(rounded(after.blobs.map((b) => b.r).sort()), `seed ${seed}`).toEqual(rounded(draw(w, wide).blobs.map((b) => b.r).sort()));
      // And it stays there.
      expect(rounded(draw(w, wide, null, after.memory).blobs), `seed ${seed} again`).toEqual(rounded(after.blobs));
    }
  });

  it("spreads a few groups over a wide screen in more than one row, and makes them bigger", () => {
    const area = { width: 1440, height: 780 };
    let share = 0;
    for (const seed of SEEDS) {
      // Every note linked, so that every one is drawn and counts towards its group's size.
      const some = workspace(seed, 5, 3);
      const w = { ...some, links: some.notes.slice(1).map((n, i) => ({ source: some.notes[i].id, target: n.id })) };
      const page = draw(w, area);
      expectClear(page, area, seed);
      const ys = page.blobs.map((b) => b.box.y);
      const xs = page.blobs.map((b) => b.box.x);
      expect(Math.max(...ys) - Math.min(...ys), `seed ${seed}: rows`).toBeGreaterThan(area.height * 0.3);
      expect(Math.max(...xs) - Math.min(...xs), `seed ${seed}: across`).toBeGreaterThan(area.width * 0.5);
      share += page.blobs.reduce((sum, b) => sum + Math.PI * b.r ** 2, 0) / (area.width * area.height) / SEEDS.length;
    }
    // Together they take a good share of the screen, not a strip across its middle.
    expect(share).toBeGreaterThan(0.1);
  });

  it("keeps the foot of the whole page clear when asked, for what was tapped to be named there", () => {
    for (const seed of SEEDS) {
      const w = workspace(seed, 9, 20);
      for (const area of SCREENS.slice(0, 2)) {
        const page = drawPage({ tree: buildTree(w.notes), links: w.links, nameOf: w.nameOf, key: null, area, px: 14, keepFoot: true });
        expectClear(page, area, seed);
        const foot = { x: area.width / 2, y: area.height - 28, w: area.width, h: 56 };
        for (const b of page.blobs) expect(overlaps(b.box, foot), `seed ${seed} ${b.id}`).toBe(false);
      }
    }
  });

  it("leaves out what 「只看標籤」 hides from lines and counts, without moving anything", () => {
    const w = workspace(3, 5, 10);
    const tree = buildTree(w.notes);
    const all = draw(w, SCREENS[1]);
    const visible = new Set(w.notes.filter((_, i) => i % 3 === 0).map((n) => n.id));
    const some = drawPage({ tree, links: w.links, nameOf: w.nameOf, key: null, area: SCREENS[1], px: 14, visible });
    expect(some.blobs.map((b) => [b.id, b.x, b.y])).toEqual(all.blobs.map((b) => [b.id, b.x, b.y]));
    expect(some.dots.every((d) => visible.has(d.id))).toBe(true);
    expect(some.pairs.every(([a, b]) => visible.has(a) && visible.has(b))).toBe(true);
    expect(some.blobs.reduce((n, b) => n + b.noteIds.length, 0)).toBe(visible.size);
  });

  it("gathers the portals past the limit into one", () => {
    const notes: Note[] = [{ id: "home", parentId: null, createdAt: "0" }, { id: "in", parentId: "home", createdAt: "1" }];
    const links: Link[] = [];
    for (let i = 0; i < 20; i++) {
      notes.push({ id: `f${i}`, parentId: null, createdAt: "2" }, { id: `k${i}`, parentId: `f${i}`, createdAt: "3" });
      links.push({ source: "in", target: `k${i}` });
    }
    const page = drawPage({ tree: buildTree(notes), links, nameOf: (id) => id, key: "home", area: SCREENS[0], px: 14 });
    expect(page.portals).toHaveLength(8);
    expect(page.portals.reduce((n, p) => n + p.count, 0)).toBe(20);
    expect(page.names.map((n) => n.id)).toContain("in");
  });

  it("lays out 2,000 notes and 3,000 links", () => {
    const seed = fixedCase(9, "one size of workspace, so that the times can be compared");
    const w = workspace(seed, 25, 80);
    const rand = random(seed);
    while (w.notes.length < 2000) w.notes.push({ id: `x${w.notes.length}`, parentId: w.notes[0].id, createdAt: "z" });
    w.notes.length = 2000;
    const ids = new Set(w.notes.map((n) => n.id));
    w.links.length = 0;
    while (w.links.length < 3000) {
      const a = w.notes[Math.floor(rand() * 2000)].id, b = w.notes[Math.floor(rand() * 2000)].id;
      if (a !== b && ids.has(a) && ids.has(b)) w.links.push({ source: a, target: b });
    }
    const time = (label: string, run: () => Page) => {
      const start = performance.now();
      const page = run();
      console.log(`2000 notes, 3000 links — ${label}: ${Math.round(performance.now() - start)} ms`);
      expectClear(page, SCREENS[1], seed);
      return page;
    };
    const first = time("whole, first time", () => draw(w, SCREENS[1]));
    time("whole, again", () => draw(w, SCREENS[1], null, first.memory));
    time("the largest folder", () => draw(w, SCREENS[1], w.notes[0].id));
  }, 60_000);
});
