// spareTyping, with random notes, random AI rewrites and random paragraphs being typed in: a paragraph being typed in is in what is
// saved exactly as it was, and everything the AI wrote is in the save or in what waits for a person.

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { splitParagraphs } from "@onden/markdown";
import { applyItems, judgeOnNote, proposeItems } from "./aiSuggestionBlocks.js";
import { spareTyping } from "./spareTyping.js";

const word = fc.constantFrom("alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel");
const paragraph = fc.tuple(fc.constantFrom("", "- ", "## "), fc.array(word, { minLength: 1, maxLength: 4 })).map(([mark, w]) => mark + w.join(" "));
const join = (ps: readonly string[]) => ps.join("\n\n");
const bodies = (text: string) => splitParagraphs(text).map((p) => p.body);

type Op = { kind: "keep" } | { kind: "drop" } | { kind: "rewrite"; to: string } | { kind: "after"; add: string } | { kind: "split"; add: string };
const op: fc.Arbitrary<Op> = fc.oneof(
  fc.constant({ kind: "keep" } as const), fc.constant({ kind: "drop" } as const),
  paragraph.map((to) => ({ kind: "rewrite", to }) as const), paragraph.map((add) => ({ kind: "after", add }) as const),
  paragraph.map((add) => ({ kind: "split", add }) as const),
);

describe("spareTyping", () => {
  it("never changes a paragraph being typed in, and loses nothing the AI wrote", () => {
    // (every paragraph is numbered, so which one is which is never a guess)
    const note = fc.array(paragraph, { minLength: 1, maxLength: 7 }).map((ps) => ps.map((p, i) => `${p} n${i}`));
    fc.assert(fc.property(note, fc.array(op, { minLength: 7, maxLength: 7 }), fc.array(fc.boolean(), { minLength: 7, maxLength: 7 }), (ps, ops, typing) => {
      const base = join(ps);
      const proposed = join(ps.flatMap((p, i) => {
        const o = ops[i]!;
        if (o.kind === "drop") return [];
        if (o.kind === "rewrite") return [`${o.to} r${i}`];
        if (o.kind === "after") return [p, `${o.add} a${i}`];
        if (o.kind === "split") return [`${p} s${i}`, `${o.add} a${i}`];
        return [p];
      }));
      const busy = new Set(ps.flatMap((_, i) => (typing[i] ? [i] : [])));
      const { save, held } = spareTyping({ base, proposed }, base, { typed: busy, joinedAbove: new Set() });
      const saved = bodies(save.proposed);
      for (const i of busy) expect(saved).toContain(splitParagraphs(base)[i]!.body);
      for (const written of bodies(proposed)) expect([...saved, ...bodies(held ?? "")]).toContain(written);
      if (busy.size === 0) expect(save.proposed).toBe(proposed);
    }), { numRuns: 2_000 });
  });

  it("holds the new place of a paragraph moved out of where someone is typing, so it is not in the note twice", () => {
    const base = "one\n\ntwo\n\nthree";
    const { save } = spareTyping({ base, proposed: "two\n\nthree\n\none" }, base, { typed: new Set([0]), joinedAbove: new Set() });
    expect(bodies(save.proposed).filter((b) => b === "one")).toHaveLength(1);
  });

  // Splitting and joining are two changes: one saved without the other leaves words in the note twice, or nowhere.
  const short = "Cats sleep most of the day.", long = "Dogs need walks, toys and company every day.";
  const typed = `${short} Typed.`;
  it.each([
    ["splits the front off", `${short} ${long} Typed.`, `${short}\n\n${long} Typed.`, 0],
    ["splits the end off", `${long} ${short} Typed.`, `${short} Typed.\n\n${long}`, 0],
    ["joins it to the one above", `${long}\n\n${typed}`, `${long} ${typed}`, 1],
    ["joins it to the one below", `${typed}\n\n${long}`, `${typed} ${long}`, 0],
    ["joins the one above into it", `${long}\n\n${typed}`, `${typed} ${long}`, 1],
    ["moves a few of its words up", `Shopping today.\n\nRemember milk, eggs. Then go home by the river.`, `Shopping today. Milk, eggs.\n\nRemember. Then go home by the river.`, 1],
    ["moves one of its words down", `Apples are sweet today\n\nbread is fresh`, `Apples are sweet\n\ntoday bread is fresh`, 0],
    ["moves one word from elsewhere into it", `然後天黑了\n\n我們先吃飯再回家`, `天黑了\n\n我們然後先吃飯再回家`, 1],
  ])("saves nothing of an edit that %s where someone is typing", (_name, base, proposed, at) => {
    const { save, held } = spareTyping({ base, proposed }, base, { typed: new Set([at]), joinedAbove: new Set() });
    expect(save.proposed).toBe(base);
    expect(held).toBe(proposed);
  });

  // Every paragraph is its own numbered words; the AI only moves them about and adds its own, on the note it read or an older one.
  type Move = "keep" | "splitFront" | "splitEnd" | "joinUp" | "joinDown" | "toEnd" | "add" | "wordUp" | "wordDown";
  const move = fc.constantFrom<Move>("keep", "keep", "splitFront", "splitEnd", "joinUp", "joinDown", "toEnd", "add", "wordUp", "wordDown");
  it("has every word once in what is saved, and once when what waits is accepted too", () => {
    const six = <T,>(a: fc.Arbitrary<T>) => fc.array(a, { minLength: 6, maxLength: 6 });
    fc.assert(fc.property(fc.integer({ min: 2, max: 6 }), six(move), six(fc.boolean()), fc.boolean(), (n, moves, typing, stale) => {
      const words = (i: number) => [1, 2, 3, 4, 5, 6].map((k) => `p${i}w${k}`);
      const ps = Array.from({ length: n }, (_, i) => words(i));
      const base = join(ps.map((w) => `${w.slice(0, 3).join(" ")}. ${w.slice(3).join(" ")}.`));
      const out: string[] = [], last: string[] = [], added: string[] = [];
      let carried = "";
      const left = ps.map((w) => [...w]);
      left.forEach((w, i) => {
        const a = `${w.slice(0, 3).join(" ")}.`, b = `${w.slice(3).join(" ")}.`, whole = `${a} ${b}`;
        const at = (text: string) => { out.push(carried ? `${carried} ${text}` : text); carried = ""; };
        const m = moves[i]!;
        // One numbered word alone: this paragraph's last goes to the start of the next, or the next one's first comes up to here.
        const up = m === "wordUp" && i < n - 1 && !carried, down = m === "wordDown" && i < n - 1 && !carried;
        if (up) { at(`${whole} ${left[i + 1]!.shift()!}`); }
        else if (down) { at(`${a} ${w.slice(3, -1).join(" ")}.`); carried = w.at(-1)!; }
        else if (m === "splitFront" || m === "splitEnd") { at(a); out.push(b); }
        else if (m === "joinUp" && out.length && !carried) out[out.length - 1] += ` ${whole}`;
        else if (m === "joinDown" && i < n - 1) carried = carried ? `${carried} ${whole}` : whole;
        else if (m === "toEnd") last.push(whole);
        else if (m === "add") { at(whole); added.push(`ai${i}`); out.push(`ai${i}`); }
        else at(whole);
      });
      if (carried) out.push(carried);
      const proposed = join([...out, ...last]);
      const busy = new Set(ps.flatMap((_, i) => (typing[i] ? [i] : [])));
      const current = stale ? join(bodies(base).map((p, i) => (busy.has(i) ? `${p} me${i}` : p))) : base;
      const { save, held } = spareTyping({ base, proposed }, current, { typed: busy, joinedAbove: new Set() });
      const saved = save.proposed === save.base ? current : save.proposed;
      for (const i of busy) expect(bodies(saved)).toContain(bodies(current)[i]);
      const count = (text: string, w: string) => text.split(/[^a-z0-9]+/).filter((t) => t === w).length;
      for (const w of ps.flat()) expect(count(saved, w), `${w} saved`).toBe(1);
      // What the AI added is saved or waits, once. Accepting gives every word once too, on a note it read as it is; where the person
      // had changed it since, that place is shown to them as theirs and cannot be accepted, as with any suggestion.
      for (const w of added) {
        expect(Math.max(count(saved, w), count(held ?? "", w)), w).toBe(1);
      }
      if (stale) return;
      const items = proposeItems(base, held ?? base).map((d, seq) => ({ ...d, seq }));
      const judged = judgeOnNote(base, saved, [], items);
      const accepted = applyItems(saved, judged.asLeft ? items : judged.items).markdown;
      for (const w of [...ps.flat(), ...added]) expect(count(accepted, w), `${w} accepted`).toBe(1);
    }), { numRuns: 3_000 });
  });

  it("does not take a word the note has twice or more for one that moved", () => {
    const base = "the cat sat on the mat\n\nthe dog ran";
    const { save } = spareTyping({ base, proposed: "a cat sat on the mat\n\nthe dog ran to the door" }, base, { typed: new Set([0]), joinedAbove: new Set() });
    expect(save.proposed).toBe("the cat sat on the mat\n\nthe dog ran to the door");
  });

  it("says why nothing is saved when more would have to wait than one suggestion holds", () => {
    const base = join(Array.from({ length: 210 }, (_, i) => `- item ${i}`));
    const proposed = join(Array.from({ length: 210 }, (_, i) => `- changed ${i}`));
    const busy = { typed: new Set(Array.from({ length: 210 }, (_, i) => i)), joinedAbove: new Set<number>() };
    expect(() => spareTyping({ base, proposed }, base, busy)).toThrow(/someone is typing/);
  });

  it("saves a change elsewhere in a note too long to cut into places, and says why it cannot where someone is typing", () => {
    const base = join(Array.from({ length: 4_100 }, (_, i) => `- item ${i}`));
    const busy = { typed: new Set([10]), joinedAbove: new Set<number>() };
    const elsewhere = base.replace("- item 4000", "- item 4000, by the AI");
    expect(spareTyping({ base, proposed: elsewhere }, base, busy)).toEqual({ save: { base, proposed: elsewhere }, held: null });
    expect(() => spareTyping({ base, proposed: base.replace("- item 10\n", "- changed\n") }, base, busy)).toThrow(/someone is typing/);
  });
});
