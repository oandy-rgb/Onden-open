// The paragraph merge never hides a change: text one writer removed does not come back unasked, and a move is not dropped by a join
// (services/noteMerge). Replay a red run: NOTE_MERGE_SEED=<n>.
import { describe, expect, it } from "vitest";
import { composeParagraphs } from "../services/noteMerge/compose.js";
import { sameParagraph } from "../services/noteMerge/same.js";
import { splitUnits } from "../services/eventLog/bodyMergeMoves.js";
import { makeRng, type Rng } from "./helpers/distSim/rng.js";
import { seedFrom } from "./helpers/propsConfig.js";

const paras = (...p: string[]) => p.join("\n\n") + "\n";
/** Writers A, B, C…; the first listed wins a conflict. */
const writers = (base: string, texts: readonly string[]) => composeParagraphs(base, texts.map((text, k) => ({ writer: { origin: "abcd"[k]!, seq: 1 }, text })))!;
/** Every order the writers can be listed in. */
const orders = <T>(xs: readonly T[]): T[][] => (xs.length < 2 ? [[...xs]] : xs.flatMap((x, i) => orders(xs.filter((_, k) => k !== i)).map((rest) => [x, ...rest])));
const squash = (s: string) => s.replace(/\n+/g, "\n").trim();

const SHOP = "要買的東西有牛奶雞蛋和麵包";
const [ONE, TWO, THREE] = ["開頭的一段話在這裡", "中間的另外一件事情", "最後收尾用的句子"];
const BASE = paras(ONE, SHOP, TWO, THREE);
const gone = paras(ONE, TWO, THREE);
const moved = paras(ONE, TWO, THREE, `${SHOP}記得帶袋子`);

describe("a paragraph removed by one writer, moved and edited by another", () => {
  it.each([
    ["two writers", [gone, moved]],
    ["a third edits another paragraph", [gone, moved, paras(`${ONE}補充`, SHOP, TWO, THREE)]],
    ["two remove it, one moves it", [gone, paras(ONE, TWO, `${THREE}改`), moved]],
    ["four writers", [gone, moved, paras(`${ONE}補充`, SHOP, TWO, THREE), paras(ONE, SHOP, TWO, THREE, "另外新增的一段")]],
  ])("%s: asked, the removed paragraph as base and an empty side, in every order", (_name, texts) => {
    for (const order of orders(texts)) {
      const r = writers(BASE, order);
      expect(r.clean, r.merged).toBe(false);
      const named = r.conflicts.filter((c) => c.base.includes(SHOP));
      expect(named, JSON.stringify(r.conflicts)).toHaveLength(1);
      const sides = [named[0]!.incoming, named[0]!.current].map((t) => t.trim()).sort();
      expect(sides).toEqual(["", `${SHOP}記得帶袋子`]);
      // shown is whichever of the two the winner wrote
      const removerFirst = order.findIndex((t) => !t.includes(SHOP)) < order.indexOf(moved);
      expect(r.merged.includes(SHOP)).toBe(!removerFirst);
    }
  });

  it("the moved copy is offered when the remover wins, and the rest of the note is merged", () => {
    const r = writers(BASE, [paras(ONE, TWO, `${THREE}改`), moved]);
    expect(r.merged).toBe(paras(ONE, TWO, `${THREE}改`));
  });

  it("moved as it was is a move, which this merge leaves to the lines", () => {
    expect(composeParagraphs(BASE, [{ writer: { origin: "a", seq: 1 }, text: gone }, { writer: { origin: "b", seq: 1 }, text: paras(ONE, TWO, THREE, SHOP) }])).toBeNull();
  });
});

describe("text one writer removed that stands elsewhere in another's version", () => {
  const TWICE = "先把報告寫完。週五以前交給助教。";
  it.each([
    ["one of its sentences moved into another paragraph", paras(ONE, TWICE, TWO), paras(ONE, TWO), paras(ONE, "先把報告寫完。", `${TWO}。週五以前交給助教。`)],
    ["it was joined to the one before and trimmed", paras(ONE, TWO, "牛奶雞蛋麵包"), paras(ONE, TWO), paras(ONE, `${TWO}牛奶麵包`)],
    ["it was joined to another and moved away", paras(ONE, SHOP, TWO, THREE), paras(ONE, TWO, THREE), paras(`${SHOP}${TWO}記得帶袋子`, ONE, THREE)],
    ["both cut a sentence and only one pasted it", paras("甲。乙句子很長。", "丙。", "丁。", "戊。"), paras("甲。", "丙。", "丁。", "戊。新"), paras("甲。", "丙。", "丁。乙句子很長。", "戊。")],
  ])("%s: asked", (_name, base, x, y) => {
    for (const order of orders([x, y])) expect(writers(base, order).clean, writers(base, order).merged).toBe(false);
  });

  it("a copy is not a move: the original goes, the edited copy is added, nothing to ask", () => {
    const r = writers(BASE, [gone, paras(ONE, SHOP, TWO, THREE, `${SHOP}記得帶袋子`)]);
    expect(r).toEqual({ merged: paras(ONE, TWO, THREE, `${SHOP}記得帶袋子`), clean: true, conflicts: [] });
  });

  it.each([
    ["rewords another paragraph", paras(ONE, SHOP, `${TWO}改過字`, THREE), paras(ONE, `${TWO}改過字`, THREE)],
    ["adds a paragraph", paras(ONE, SHOP, TWO, "全新加上去的內容", THREE), paras(ONE, TWO, "全新加上去的內容", THREE)],
    ["removes another paragraph", paras(ONE, SHOP, THREE), paras(ONE, THREE)],
  ])("a paragraph removed while the other %s: not asked", (_name, other, expected) => {
    for (const order of orders([gone, other])) expect(writers(BASE, order)).toEqual({ merged: expected, clean: true, conflicts: [] });
  });
});

describe("a deleted part that the other writer kept", () => {
  it("half a paragraph removed, the other splits it and adds to the kept half: asked", () => {
    const base = paras("買牛奶。去還書。", "尾巴");
    for (const order of orders([paras("去還書。", "尾巴"), paras("買牛奶明天。", "去還書。", "尾巴")])) expect(writers(base, order).clean).toBe(false);
  });

  it("one word of a removed paragraph left in the other's join: asked, with both texts whole", () => {
    const base = paras("買牛奶雞蛋", "去圖書館還書", "尾巴");
    const [without, joined] = [paras("去圖書館還書", "尾巴"), paras("雞蛋去圖書館還書", "尾巴")];
    for (const order of orders([without, joined])) {
      const said = writers(base, order);
      expect(said.clean).toBe(false);
      expect([said.merged, said.merged.replace(said.conflicts[0]!.incoming, () => said.conflicts[0]!.current)]).toEqual(order);
    }
  });
});

// lines that differ in a few words are still told apart: the shared words say which paragraph one is, not that it is another
describe("a paragraph removed by one and edited in place by another, among paragraphs of one pattern", () => {
  it.each([
    ["Chinese", paras("星期一晚上在活動中心討論預算分配的事情", "星期一晚上在活動中心討論迎新茶會的事情", "尾巴"),
      paras("星期一晚上在活動中心討論預算分配的事情", "尾巴"), paras("星期一晚上在活動中心討論預算分配的事情", "星期一晚上在活動中心討論期末成發的事情", "尾巴")],
    ["a task list", "- [ ] 上台報告：陳大文林美玲\n- [ ] 上台報告：王小明李大華\n- [ ] 收拾\n", "- [ ] 上台報告：陳大文林美玲\n- [ ] 收拾\n",
      "- [ ] 上台報告：陳大文林美玲\n- [ ] 上台報告：趙子龍張三豐\n- [ ] 收拾\n"],
    ["English", paras("Meeting with Alice at the library on Monday", "Meeting with Robert at the library on Monday", "end"),
      paras("Meeting with Alice at the library on Monday", "end"), paras("Meeting with Alice at the library on Monday", "Meeting with Carol at the library on Monday", "end")],
    ["a short one, told by its place between two untouched neighbours", paras("開頭的一段話", "王小明", "結尾的一段話"),
      paras("開頭的一段話", "結尾的一段話"), paras("開頭的一段話", "趙子龍", "結尾的一段話")],
  ])("%s: asked", (_name, base, gone, edited) => {
    for (const order of orders([gone, edited])) expect(writers(base, order).clean, writers(base, order).merged).toBe(false);
  });
});

// each writer moved something, and the two orders cannot both hold: nobody is asked, and every word stands once (NOTE_MERGE_SEED=715334030 drew this)
describe("moves that contradict each other", () => {
  const p = ["一丁丂七丄丅丆万", "丈三上下丌不与丏丐丑", "丒专且丕世丗丘丙", "业丛东丝丞丟丠両", "丢丣两严並丧丨丩个丫", "丬中丮丯丰丱串丳"];
  const x = paras(p[0]!, p[1]!, `${p[4]}${p[5]}临丵`, p[2]!, p[3]!);
  const y = paras(p[0]!, `${p[2]}${p[3]}`, `${p[1]}丶丷`, p[4]!, p[5]!);
  it("the same words, once each, in every order of the writers", () => {
    for (const order of orders([x, y])) {
      const r = writers(paras(...p), order);
      expect(r.clean, r.merged).toBe(true);
      for (const word of [...p, "临丵", "丶丷"].join("").match(/../g)!) expect(r.merged.split(word).length, word).toBe(2);
    }
  });
});

describe("asked only when it has to be", () => {
  // both clear the done item first, then each goes on: the ticked box's `x` is not a sentence pasted twice
  it("two writers remove the same done item and tick different ones: merged", () => {
    const base = paras("- [x] 倒垃圾\n- [ ] 牛奶\n- [ ] 雞蛋\n- [ ] 麵包");
    const r = writers(base, [paras("- [x] 牛奶\n- [ ] 雞蛋\n- [ ] 麵包"), paras("- [ ] 牛奶\n- [ ] 雞蛋\n- [x] 麵包")]);
    expect(r).toEqual({ merged: paras("- [x] 牛奶\n- [ ] 雞蛋\n- [x] 麵包"), clean: true, conflicts: [] });
  });

  it("both remove a paragraph and each types a new one that shares only common characters with it: merged", () => {
    const base = paras("舊的那一段說的是要去哪裡的事", ONE, TWO);
    const r = writers(base, [paras(`${ONE}，甲的補充`, TWO), paras(ONE, `${TWO}，乙的補充`)]);
    expect(r).toEqual({ merged: paras(`${ONE}，甲的補充`, `${TWO}，乙的補充`), clean: true, conflicts: [] });
  });

  it("one removes a paragraph, the other writes it anew with nothing of it, and neither simply removed its neighbour: still asked", () => {
    const base = paras("甲乙丙丁戊", "己庚辛壬癸", "尾");
    expect(writers(base, [paras("完全另外的一段話", "又是另外一段話", "尾"), paras("不相干的文字在此", "第二個不相干段落", "尾")]).clean).toBe(false);
  });
});

describe("a join and a paragraph another writer moved in between", () => {
  const [A, B, C] = ["甲段落要放到中間去的內容", "星期三晚上要開社團幹部會議", "圖書館借的兩本書記得歸還"];
  const base = paras(A, B, C);
  const between = paras(B, `${A}改過`, C);
  const joined = paras(A, `${B}${C}`);

  it("moved and edited: the join and the move are asked, in either order", () => {
    for (const order of orders([between, joined])) {
      const r = writers(base, order);
      expect(r.clean, r.merged).toBe(false);
      expect(squash(r.merged)).toBe(squash(order[0]!));
    }
  });

  it("three writers, the third changes nothing they touched: still asked", () => {
    for (const order of orders([between, joined, paras(A, B, C, "後來補上的一段")])) expect(writers(base, order).clean).toBe(false);
  });

  it("a new paragraph between them is not bound to the join", () => {
    const fresh = paras(A, B, "全新插入的完全無關文字", C);
    for (const order of orders([fresh, joined])) expect(writers(base, order).clean, writers(base, order).merged).toBe(true);
  });
});

// short lines of one pattern: rewording the middle leaves them under sameParagraph's 0.65
const SHORT = [
  (slot: string) => `- [ ] 上台報告：${slot}`,
  (slot: string) => `記得問老師${slot}要怎麼準備`,
  (slot: string) => `${slot}的資料交給助教`,
  (slot: string) => `Meet ${slot} at noon`,
];

describe("a short line of one pattern, removed by one writer, moved and reworded by another", () => {
  it.each(SHORT.map((line) => [line("○○"), line] as const))("%s: asked, in either order", (_name, line) => {
    const [was, now] = [line("預算分配"), line("迎新茶會")];
    const base = paras(ONE, was, TWO, THREE);
    for (const order of orders([gone, paras(ONE, TWO, THREE, now)])) {
      const r = writers(base, order);
      expect(r.clean, r.merged).toBe(false);
      expect(r.conflicts.map((c) => c.base.trim())).toEqual([was]);
      expect([r.conflicts[0]!.incoming, r.conflicts[0]!.current].map((t) => t.trim()).sort()).toEqual(["", now]);
    }
  });

  it("the remover also types a line that begins and ends otherwise: still asked", () => {
    const base = paras(ONE, "- [ ] 上台報告：預算分配", TWO);
    expect(writers(base, [paras(ONE, TWO, "- [ ] 買兩本新的筆記本"), paras(ONE, TWO, "- [ ] 上台報告：迎新茶會")]).clean).toBe(false);
  });

  it("both remove a line and one types an unrelated one: merged", () => {
    const base = paras(ONE, "- [ ] 上台報告：預算分配", TWO);
    expect(writers(base, [gone, paras(ONE, TWO, THREE, "- [ ] 買兩本新的筆記本")]).clean).toBe(true);
  });

  it("a line of the pattern added while nobody removed one: merged", () => {
    const base = paras(ONE, "- [ ] 上台報告：預算分配", TWO);
    expect(writers(base, [paras(ONE, "- [ ] 上台報告：預算分配", TWO, "- [ ] 上台報告：迎新茶會"), paras(`${ONE}補充`, "- [ ] 上台報告：預算分配", TWO)]).clean).toBe(true);
  });
});

describe("the same paragraph, edited", () => {
  const unit = (t: string) => splitUnits(t).units[0]!;
  it("is told by the kind and Dice 0.65", () => {
    expect(sameParagraph(unit(SHOP), unit(`${SHOP}記得帶袋子`))).toBe(true);
    expect(sameParagraph(unit(SHOP), unit(`- ${SHOP}`))).toBe(false);
    expect(sameParagraph(unit(SHOP), unit(TWO))).toBe(false);
  });
});

// ---- random histories ----------------------------------------------------------------------------------------------------------------------------

/** Each word is two characters no other word has, so a paragraph is told from every other. */
function history(rng: Rng, people: number) {
  let n = 0;
  const word = () => String.fromCodePoint(0x4e00 + 2 * n, 0x4e00 + 2 * n++ + 1);
  const paragraph = () => Array.from({ length: 4 + rng.int(3) }, word);
  const base = Array.from({ length: 3 + rng.int(6) }, paragraph);
  /** The base paragraphs whose words `p` holds. */
  const from = (p: readonly string[]) => base.flatMap((q, i) => (q.some((w) => p.includes(w)) ? [i] : []));
  const write = () => {
    const mine = base.map((p) => [...p]);
    const moved = new Set<number>();
    for (let step = 0, steps = 1 + rng.int(2); step < steps; step++) {
      const at = rng.int(mine.length), kind = rng.next(), p = mine[at];
      if (!p) mine.push(paragraph());
      else if (kind < 0.25) p.splice(rng.int(p.length + 1), 0, word());
      else if (kind < 0.45) mine.splice(at, 1);
      else if (kind < 0.55) mine.splice(rng.int(mine.length + 1), 0, paragraph());
      else if (kind < 0.65 && mine[at + 1]) mine.splice(at, 2, [...p, ...mine[at + 1]!]);
      else {
        for (const i of from(p)) moved.add(i);
        mine.splice(at, 1);
        mine.splice(rng.int(mine.length + 1), 0, [...p, word()]);
      }
    }
    return { mine, moved };
  };
  const written = Array.from({ length: people }, write);
  return { base, sides: written.map((w) => w.mine), moved: written.map((w) => w.moved), from };
}

const render = (ps: string[][]) => paras(...ps.map((p) => p.join("")));

/**
 * The orders some writer's move asks for that no other move contradicts and `merged` does not show. A move asks for the paragraph to stand, against
 * every other, as its writer has it; the paragraphs nobody moved stay in the base's order. Orders that go round in a circle contradict each other.
 */
function lostMoves(h: ReturnType<typeof history>, merged: string): string[] {
  const n = h.base.length;
  const before = h.base.map(() => new Array<boolean>(n).fill(false));
  const asked: Array<[number, number]> = [];
  const movedByAny = new Set(h.moved.flatMap((m) => [...m]));
  const untouched = (i: number) => !movedByAny.has(i) && h.sides.every((side) => side.some((p) => p.join("") === h.base[i]!.join("")));
  for (let x = 0; x < n; x++) for (let y = x + 1; y < n; y++) if (!movedByAny.has(x) && !movedByAny.has(y)) before[x]![y] = true;
  h.sides.forEach((side, k) => {
    const at = new Map(side.flatMap((p, j) => h.from(p).map((i) => [i, j] as const)));
    for (const m of h.moved[k]!) {
      for (let z = 0; z < n; z++) {
        const [a, b] = [at.get(m), at.get(z)];
        if (a === undefined || b === undefined || a === b) continue;
        const [x, y] = a < b ? [m, z] : [z, m];
        before[x]![y] = true;
        // asked for only against a paragraph every writer left as it was: where another moved one stands is theirs to say, and of two neighbours both
        // edited and swapped the texts do not tell which moved. Every order still counts towards a circle.
        if (untouched(z)) asked.push([x, y]);
      }
    }
  });
  const reaches = before.map((row) => [...row]);
  for (let via = 0; via < n; via++) for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) reaches[x]![y] ||= reaches[x]![via]! && reaches[via]![y]!;
  const shownAt = (i: number) => Math.min(...h.base[i]!.map((w) => merged.indexOf(w)).filter((k) => k >= 0));
  return asked.filter(([x, y]) => !reaches[y]![x] && Number.isFinite(shownAt(x)) && Number.isFinite(shownAt(y)) && shownAt(x) > shownAt(y))
    .map(([x, y]) => `${h.base[x]!.join("")} should stand before ${h.base[y]!.join("")}`);
}

const SEED = seedFrom("NOTE_MERGE_SEED");

describe("random histories of removals, moves and joins", () => {
  it.each([["the fixed seed", 20261225, 2], ["the fixed seed, three writers", 31415926, 3], ["a fresh seed", SEED, 2], ["a fresh seed, three writers", SEED + 1, 3]])(
    "%s: said merged, no removed paragraph is back and no move is lost", (_name, seed, people) => {
      let merged = 0;
      const wrong: string[] = [];
      for (let i = 0; i < 6000; i++) {
        const h = history(makeRng(seed * 1000 + i), people);
        const [base, texts] = [render(h.base), h.sides.map(render)];
        if (new Set(texts.filter((t) => t !== base)).size < 2) continue;
        const r = composeParagraphs(base, texts.map((text, k) => ({ writer: { origin: "abcd"[k]!, seq: 1 }, text })));
        if (!r?.clean) continue;
        merged++;
        // counted by whole paragraphs, told by their first word
        for (const p of h.base) {
          const first = p[0]!;
          const removedBySome = h.sides.some((s) => s.every((q) => !q.includes(first) && p.filter((w) => q.includes(w)).length === 0));
          if (removedBySome && r.merged.includes(first)) wrong.push(`NOTE_MERGE_SEED=${SEED} seed ${seed} run ${i}: removed, back\n${base}--- ${texts.join("--- ")}=> ${r.merged}`);
        }
        for (const lost of lostMoves(h, r.merged)) wrong.push(`NOTE_MERGE_SEED=${SEED} seed ${seed} run ${i}: move lost, ${lost}\n${base}--- ${texts.join("--- ")}=> ${r.merged}`);
      }
      expect(merged).toBeGreaterThan(300);
      expect(wrong.slice(0, 3)).toEqual([]);
    }, 120_000);
});

// ---- paragraphs of one pattern ---------------------------------------------------------------------------------------------------------------------

const PATTERNS = {
  Chinese: { line: (slot: string) => `星期一晚上在活動中心討論${slot}的事情`,
    slots: ["預算分配", "迎新茶會", "期末成發", "場地租借", "器材採購", "海報設計", "招生宣傳", "帳目核銷", "幹部改選", "寒訓行程", "講師邀請", "社服活動"] },
  English: { line: (slot: string) => `Meeting with ${slot} at the library on Monday`,
    slots: ["Alice", "Robert", "Carol", "Daniel", "Evelyn", "Frank", "Grace", "Howard", "Irene", "Jason", "Karen", "Louis"] },
};

describe("random histories of paragraphs of one pattern, removed and edited in place", () => {
  it.each(Object.entries(PATTERNS).flatMap(([name, pattern]) => [[name, "the fixed seed", pattern, 20261225] as const, [name, "a fresh seed", pattern, SEED] as const]))(
    "%s, %s: said merged, nothing removed by one and rewritten by the other", (_name, _which, { line, slots }, seed) => {
      let merged = 0;
      const wrong: string[] = [];
      for (let i = 0; i < 3000; i++) {
        const rng = makeRng(seed * 1000 + i);
        const free = [...slots];
        const take = () => free.splice(rng.int(free.length), 1)[0]!;
        const base = Array.from({ length: 2 + rng.int(3) }, take);
        // each writer removes or rewrites one or two of the lines, where they stand
        const sides = [0, 1].map(() => {
          const mine: Array<string | null> = [...base];
          for (let step = 0, steps = 1 + rng.int(2); step < steps; step++) mine[rng.int(mine.length)] = rng.chance(0.5) ? null : take();
          return mine;
        });
        const text = (ls: ReadonlyArray<string | null>) => paras(...ls.flatMap((l) => (l === null ? [] : [line(l)])), "尾巴");
        const r = writers(text(base), sides.map(text));
        if (!r.clean || text(sides[0]!) === text(sides[1]!)) continue;
        merged++;
        base.forEach((_, at) => {
          const [x, y] = [sides[0]![at], sides[1]![at]];
          const rewritten = x === null ? y : y === null ? x : null;
          if ((x === null) !== (y === null) && rewritten !== base[at] && r.merged.includes(line(rewritten!))) {
            wrong.push(`NOTE_MERGE_SEED=${SEED} seed ${seed} run ${i}\n${text(base)}--- ${sides.map(text).join("--- ")}=> ${r.merged}`);
          }
        });
      }
      expect(merged).toBeGreaterThan(100);
      expect(wrong.slice(0, 3)).toEqual([]);
    }, 120_000);
});
