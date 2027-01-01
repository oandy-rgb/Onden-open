// Property tests of an AI suggestion's paragraph items (services/aiSuggestionBlocks):
// what proposeItems cuts a proposal into and what applyItems writes back.
//
// DB-free. Run count and seed come from PROPS_RUNS / PROPS_SEED (helpers/propsConfig.ts).
//
// The properties, for a note `base` and an AI's text `proposed`:
//   1. accept every item   → exactly `proposed`, byte for byte (tight and loose
//                            lists, heading gaps, tables, code, quotes, `^id` included);
//   2. accept none         → exactly `base`;
//   3. accept some         → every block is one of the two versions' blocks, and every
//                            separator between two blocks is the separator one of the
//                            versions had after that block: no blank line made up,
//                            no list pulled apart.
// And two whitespace rules: a tight ↔ loose change is a place (never "no change"),
// while one blank line versus two is not.
//
// Texts use the separators "\n" and "\n\n" only (the rest is the second rule).

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { splitParagraphs, type Paragraph } from "@onden/markdown";
import { applyItems, judgeOnNote, proposeItems, type ItemDraft } from "../../services/aiSuggestionBlocks.js";
import { check } from "../helpers/propsConfig.js";

import { pair, doc, render } from "../helpers/markdownDocPairs.js";

// ── Helpers ──────────────────────────────────────────────────────────────────

const apply = (base: string, items: readonly ItemDraft[]) => {
  const r = applyItems(base, items);
  expect(r.missing).toEqual([]);
  return r.markdown;
};

/** The separator each paragraph text had in `markdown` (the last one: either default). */
function afters(markdown: string, into: Map<string, Set<string>>): void {
  const ps = splitParagraphs(markdown);
  ps.forEach((p, i) => {
    for (const key of [p.text, p.body]) {
      const set = into.get(key) ?? into.set(key, new Set()).get(key)!;
      if (i < ps.length - 1) set.add(markdown.slice(p.end, ps[i + 1]!.start));
      else { set.add("\n"); set.add("\n\n"); }
    }
  });
}

describe("AI suggestion items", () => {
  it("accepting every item gives the proposal back verbatim; accepting none keeps the note", () => {
    check(fc.property(pair, ({ base, proposed }) => {
      const items = proposeItems(base, proposed);
      expect(apply(base, items)).toBe(proposed);
      expect(apply(base, [])).toBe(base);
    }));
  });

  // Nightly 2026-12-04 and issue #3048: the note repeats an id, and one of its blocks moves. The other one still standing is not the moved block's old place.
  it.each([
    ["| a | a |\n| --- | --- |\n| 1 | 2 |\n\n「幻覺」\n\na ^length\n\n一\n\n- a\n一 ^length\n\n- 一\n  - 一\n", "a ^length\n\n- 一\n  - 一 改\n一 ^length\n"],
    ["a ^caller\n\n- 一\n- a\n「幻覺」 ^caller\n\n- 「幻覺」\n", "a ^caller\n\n「幻覺」 ^caller\n\n- a 改\n"],
    ["```ts\na\n\na\n```\n一 ^length\n\na ^length\n", "一 ^length\n```ts\na\n\na\n```\na ^length\n"],
    ["a\n\nb ^x\n\nc ^x\n\n「幻覺」 ^y\n", "c ^x\n\na\n\nb ^x\n\nc ^x\n\n「幻覺」 ^y\n"],
  ])("a moved block keeps an id the note repeats: %j", (base, proposed) => {
    expect(apply(base, proposeItems(base, proposed))).toBe(proposed);
  });

  it("a partly accepted suggestion is made of the two versions' blocks and separators only", () => {
    check(fc.property(pair, fc.array(fc.boolean(), { minLength: 200, maxLength: 200 }), ({ base, proposed }, picks) => {
      const items = proposeItems(base, proposed);
      const result = apply(base, items.filter((_, i) => picks[i]));
      // (a moved block taken at its new place only is written without its `^id`: an id names one block)
      const blocks = new Set([...splitParagraphs(base), ...splitParagraphs(proposed)].flatMap((p: Paragraph) => [p.text, p.body]));
      const separatorsOf = new Map<string, Set<string>>();
      afters(base, separatorsOf);
      afters(proposed, separatorsOf);
      const parts = splitParagraphs(result);
      // an id names one block: when neither text repeats one, a partly accepted note does not either
      const idsOf = (text: string) => splitParagraphs(text).flatMap((p) => (p.blockId ? [p.blockId] : []));
      if (new Set(idsOf(base)).size === idsOf(base).length && new Set(idsOf(proposed)).size === idsOf(proposed).length) {
        expect(new Set(idsOf(result)).size, `an id twice in ${JSON.stringify(result)}`).toBe(idsOf(result).length);
      }
      parts.forEach((p, i) => {
        expect(blocks.has(p.text), `block ${JSON.stringify(p.text)} is in neither version`).toBe(true);
        if (i < parts.length - 1) {
          const gap = result.slice(p.end, parts[i + 1]!.start);
          // The one separator not taken from a version: a blank line where a bare line break would
          // run two blocks into one paragraph (the block between them was left out), or a text line that would become part of the list item above it.
          const next = parts[i + 1]!.text;
          const joined = splitParagraphs(`${p.text}\n${next}`);
          const needed = gap === "\n\n" && (joined.length !== 2 || (joined[1]!.kind === "text" && (joined[0]!.kind === "listItem" || joined[0]!.kind === "quote")));
          expect(separatorsOf.get(p.text)!.has(gap) || needed, `separator ${JSON.stringify(gap)} after ${JSON.stringify(p.text)}`).toBe(true);
        }
      });
    }));
  });

  // A note that repeats paragraphs, one of them moved, and the person rewrote it where it was (ids not repeated: #4054).
  it("one place at a time ends like all at once when the person rewrote a moved paragraph", () => {
    const words = fc.constantFrom("y", "y", "a", "> q");
    const note = fc.record({
      blocks: fc.array(words, { minLength: 1, maxLength: 4 }),
      gaps: fc.array(fc.constantFrom("\n", "\n\n"), { minLength: 5, maxLength: 5 }),
      at: fc.nat(4),
    }).map(({ blocks, gaps, at }) => {
      const all: string[] = [...blocks];
      all.splice(at % (blocks.length + 1), 0, "y ^aa");
      return all.map((b, i) => b + (i < all.length - 1 ? gaps[i] : "\n")).join("");
    });
    let moves = 0;
    check(fc.property(note, fc.nat(4), fc.constantFrom("\n", "\n\n"), fc.boolean(), fc.boolean(), (base, to, gap, keepId, deleteFirst) => {
      const paragraphs = splitParagraphs(base);
      const order = paragraphs.map((p) => p.text);
      order.splice(to % paragraphs.length, 0, ...order.splice(order.findIndex((text) => text.endsWith("^aa")), 1));
      const items = proposeItems(base, order.join(gap) + "\n").map((item, seq) => ({ ...item, seq }));
      const remove = items.find((i) => i.kind === "delete");
      const add = items.find((i) => i.kind === "insert");
      if (items.length !== 2 || !remove || !add) return;
      moves++;
      const old = paragraphs.flatMap((p) => (p.text === remove.baseText ? [p] : []))[remove.baseOccurrence]!;
      const mine = base.slice(0, old.start) + "mine" + (keepId && old.blockId ? ` ^${old.blockId}` : "") + base.slice(old.end);

      let one = mine;
      const done: typeof items = [];
      for (const item of deleteFirst ? [remove, add] : [add, remove]) {
        const judged = judgeOnNote(base, one, done, [item]);
        const missing = !judged.asLeft && judged.missing.length > 0;
        expect(missing).toBe(item === remove);
        if (missing) continue;
        one = judged.asLeft ? applyItems(base, [item]).markdown : applyItems(one, judged.items).markdown;
        done.push(item);
      }
      const whole = judgeOnNote(base, mine, [], items);
      const all = applyItems(whole.asLeft ? base : mine, whole.asLeft ? items : whole.items).markdown;
      const bodies = (text: string) => splitParagraphs(text).map((p) => p.body).sort();
      expect(bodies(one)).toEqual(bodies(all));
    }));
    expect(moves).toBeGreaterThan(0);
  });

  it("an item for each paragraph that changed, none when nothing the reader sees differs", () => {
    check(fc.property(doc, (d) => {
      const text = render(d);
      expect(proposeItems(text, text)).toEqual([]);
    }));
  });
});

describe("AI suggestion items: the AI's own example", () => {
  const base = "作者質疑兩點：\n\n- 「幻覺」這個詞，各家的定義都不一樣。\n\n- 這些工具從來沒公開過任何評測結果。\n";
  const tight = "作者質疑兩點：\n\n- 「幻覺」這個詞，各家的定義都不一樣。\n- 這些工具從來沒公開過任何評測結果。\n";

  it("a tight list the AI sent is stored as sent, item by item", () => {
    const items = proposeItems("作者質疑兩點：\n", tight);
    expect(apply("作者質疑兩點：\n", items)).toBe(tight);
  });

  it("taking one item of a tight list does not make the list loose", () => {
    const before = "intro\n\n- a\n";
    const after = "intro\n\n- a\n- b\n- c\n";
    const items = proposeItems(before, after);
    expect(items).toHaveLength(2);
    expect(apply(before, items.slice(1))).toBe("intro\n\n- a\n- c\n");
    expect(apply(before, items.slice(0, 1))).toBe("intro\n\n- a\n- b\n");
  });

  it("loose → tight is a place of its own, not 'nothing to suggest'", () => {
    const items = proposeItems(base, tight);
    expect(items).toHaveLength(1);
    expect(apply(base, items)).toBe(tight);
    expect(apply(tight, proposeItems(tight, base))).toBe(base);
  });

  it("one blank line versus two changes nothing the reader sees", () => {
    expect(proposeItems("a\n\nb\n", "a\n\n\n\nb\n")).toEqual([]);
  });
});
