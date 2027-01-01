// An AI's suggestion accepted place by place, in any order, ends where accepting it at once does: the AI's text,
// verbatim (services/aiSuggestions.acceptSuggestionItems). The texts are the generators of
// helpers/markdownDocPairs (lists tight and loose, nested lists, tables, code, quotes, `^id`, moved paragraphs).
// A place is accepted alone each time, so each acceptance is a merge into a note that already holds the others.
//
// Run count: PROPS_RUNS (default 12: a run is a few dozen writes), seed PROPS_SEED.
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { pool, q } from "../../db.js";
import { resolveCurrentActor } from "../../spine/currentActor.js";
import { acceptSuggestionItems, createSuggestions, suggestionsForNode } from "../../services/aiSuggestions.js";
import { agentWorld } from "../helpers/agentSessionFixture.js";
import { checkAsync } from "../helpers/propsConfig.js";
import { pair } from "../helpers/markdownDocPairs.js";
import { splitParagraphs } from "@onden/markdown";
import { updateNode } from "../../services/nodeUpdate.js";
import { setAiWrite } from "../helpers/setAiWrite.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterAll(async () => { await pool.end(); });
const RUN_CAP = process.env.PROPS_RUNS ? Infinity : 12;

describe.skipIf(!isTestDb)("accepting a suggestion one place at a time", () => {
  it("in any order gives the AI's text, with no place found stale", async () => {
    const w = await agentWorld("accept-prop");
    await setAiWrite(w.agent.id, "suggest");
    const agent = await resolveCurrentActor({ id: w.agent.id, tokenScope: { tokenId: w.agent.tokenScope!.tokenId } }, w.ws);
    await checkAsync(fc.asyncProperty(pair, fc.array(fc.nat(1000), { minLength: 200, maxLength: 200 }), async ({ base, proposed }, keys) => {
      const nodeId = await w.note(base);
      const saved = await createSuggestions(w.ws, { actor: agent, proposer: { agentActorId: agent.id, sessionId: null }, nodeId, baseMarkdown: base, proposedMarkdown: proposed });
      if (!saved.suggestionId) { expect(proposed).toBe(base); return; }
      const items = (await suggestionsForNode(w.ws, nodeId, { actor: w.owner }))!.suggestions[0]!.items;
      const order = items.map((_, i) => i).sort((a, b) => keys[a]! - keys[b]! || a - b);
      for (const i of order) {
        const r = await acceptSuggestionItems(w.ws, { actor: w.owner, suggestionId: saved.suggestionId, itemIds: [items[i]!.id] });
        expect(r.stale, `item ${i} of ${JSON.stringify(order)} was stale`).toEqual([]);
      }
      const now = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [nodeId])).rows[0]!.markdown;
      expect(now).toBe(proposed);
    }), RUN_CAP);
  }, 600_000);

  async function endsOfBothWays(name: string) {
    const w = await agentWorld(name);
    await setAiWrite(w.agent.id, "suggest");
    const agent = await resolveCurrentActor({ id: w.agent.id, tokenScope: { tokenId: w.agent.tokenScope!.tokenId } }, w.ws);
    /** The note accepted at once, and one place at a time, after the person rewrote the paragraphs `which`. */
    return async (base: string, proposed: string, which: number | number[], orderOf = (n: number) => [...Array(n).keys()]): Promise<string[]> => {
      const paragraphs = splitParagraphs(base);
      const picks = paragraphs.length === 0 ? [] : [...new Set([which].flat().map((w) => w % paragraphs.length))].sort((a, b) => b - a);
      const mine = picks.reduce((text, i) => `${text.slice(0, paragraphs[i]!.start)}my own words${text.slice(paragraphs[i]!.end)}`, base);
      const ends: string[] = [];
      for (const atOnce of [true, false]) {
        const nodeId = await w.note(base);
        const saved = await createSuggestions(w.ws, { actor: agent, proposer: { agentActorId: agent.id, sessionId: null }, nodeId, baseMarkdown: base, proposedMarkdown: proposed });
        await updateNode(w.ws, nodeId, { markdown: mine }, { actor: w.owner });
        if (saved.suggestionId) {
          const items = (await suggestionsForNode(w.ws, nodeId, { actor: w.owner }))!.suggestions[0]!.items;
          if (atOnce) await acceptSuggestionItems(w.ws, { actor: w.owner, suggestionId: saved.suggestionId, itemIds: "all" });
          else for (const i of orderOf(items.length)) await acceptSuggestionItems(w.ws, { actor: w.owner, suggestionId: saved.suggestionId, itemIds: [items[i]!.id] });
        }
        ends.push((await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [nodeId])).rows[0]!.markdown);
      }
      return ends;
    };
  }

  // Repeated and moved paragraphs, with the person's own edit beside them (#3034, #3036). One place at a time may keep a
  // blank line, or end with one divider fewer of several in a row, than all at once: an intermediate step had to keep two
  // paragraphs apart, or could not tell identical dividers beside the person's words apart. Nothing else may differ.
  const shape = (text: string) => text.replace(/\n+/g, "\n").replace(/(\*\*\*\n)+/g, "***\n");
  it("when the person rewrote a paragraph first, accept all and one place at a time end the same, in any order", async () => {
    const both = await endsOfBothWays("accept-prop-edited");
    await checkAsync(fc.asyncProperty(pair, fc.nat(50), fc.array(fc.nat(1000), { minLength: 200, maxLength: 200 }), async ({ base, proposed }, which, keys) => {
      const [atOnce, inOrder] = await both(base, proposed, which);
      if (splitParagraphs(base).length === 0) return; // nothing to rewrite
      expect(shape(inOrder!)).toBe(shape(atOnce!));
      expect(atOnce).toContain("my own words");
      const [, shuffled] = await both(base, proposed, which, (n) => [...Array(n).keys()].sort((a, b) => keys[a]! - keys[b]! || a - b));
      expect(shape(shuffled!)).toBe(shape(atOnce!));
      expect(shuffled).toContain("my own words");
    }), RUN_CAP);
  }, 600_000);

  it.each([
    ["a moved paragraph the AI copies first", "# 一\n- a\n  - a\n- 一\n  - 「幻覺」\n", "- 一\n  - 「幻覺」\n- a\n  - a 改\n", 3, undefined, undefined],
    ["repeated dividers (#3034)", "- 「幻覺」\n\n***\n\n| a | 「幻覺」 |\n| --- | --- |\n| 1 | 2 |\n\n***\n\n> a\n\n***\n", "> 一\n\n***\n\n> 一\n", 45, undefined, "> 一\n\n***\n\n> 一\n\nmy own words\n"],
    ["a moved paragraph rewritten, new place first (#3036 A)", "> 一\n\n- 「幻覺」\n  - a\n\na ^000aa0\n", "a ^000aa0\n\n- 「幻覺」\n  - a\n", 3, [2, 1, 0], "a ^000aa0\n\n- 「幻覺」\n  - a\n\nmy own words\n"],
    ["the same divider deleted last (#3036 B)", "一\n\n一\n# a\n***\n\n- a\n", "***\n\n一 改\n# a\n***\n\n***\n", 3, [1, 2, 3, 4, 5, 0], undefined],
    ["a moved paragraph rewritten, the AI's copy not taken for it", "# 一\n***\n\n二\n", "# 一\n二\n\n***\n", [0, 2], [1, 0], "my own words\n***\n\nmy own words\n\n二\n"],
  ])("ends the same at once, in order and in another order: %s", async (_name, base, proposed, which, other, end) => {
    const both = await endsOfBothWays("accept-fixed");
    const [atOnce, inOrder] = await both(base, proposed, which);
    expect(inOrder).toBe(atOnce);
    if (other) expect((await both(base, proposed, which, () => other))[1]).toBe(atOnce);
    if (end) expect(atOnce).toBe(end);
    expect(atOnce).toContain("my own words");
  });

  // A note may repeat a `^id`: only the paragraph a moved one came from says whether the new place may carry it, not
  // another copy accepted before it (#3822).
  it.each([
    ["a copy accepted before the moved one", "m\n* k\nold ^caller\n", "r ^caller\n* k\nr ^caller\n", [3, 1, 2, 0]],
    ["the same beside a list", "-\nb |\n\nw ^caller\n", "w ^caller\n- b |\nu ^caller\n", [4, 1, 2, 3, 0]],
  ])("keeps every paragraph's id: %s", async (_name, base, proposed, order) => {
    const both = await endsOfBothWays("accept-ids");
    const [atOnce, placed] = await both(base, proposed, 0, () => order);
    expect(shape(placed!)).toBe(shape(atOnce!));
  });

  // A paragraph accepting wrote may read the same as one of `base`: telling them apart must not move where a later
  // new paragraph is written.
  it.each([
    ["a second divider, rewritten", "a\n\n***\n\nb\n", "a\n\n***\n\nb\n\n***\n\nc\n", [0, 1], "***", "mine", "a\n\n***\n\nb\n\nmine\n\nc\n"],
    ["a copy of the first line, rewritten", "todo\n\nm\n\nz\n", "todo\n\nnew\n\nm\n\nz\n\ntodo\n", [1, 0], "todo", "mine", "todo\n\nnew\n\nm\n\nz\n\nmine\n"],
    ["a copy of a list item, rewritten", "- a\n- k\n- b\n", "- a\n- k\n- a\n- n\n", [0, 1], "- a", "- mine", "- a\n- k\n- mine\n- n\n"],
    ["the moved paragraph rewritten at its new place, the old one still taken out", "c\n\na\n\nb\n", "a\n\nb\n\nc\n", [1, 0], "c", "mine", "a\n\nb\n\nmine\n"],
  ])("writes in the proposal's place after the person rewrote what was accepted: %s", async (_name, base, proposed, [first, then], was, mine, end) => {
    const w = await agentWorld("accept-between");
    await setAiWrite(w.agent.id, "suggest");
    const agent = await resolveCurrentActor({ id: w.agent.id, tokenScope: { tokenId: w.agent.tokenScope!.tokenId } }, w.ws);
    const nodeId = await w.note(base);
    const saved = await createSuggestions(w.ws, { actor: agent, proposer: { agentActorId: agent.id, sessionId: null }, nodeId, baseMarkdown: base, proposedMarkdown: proposed });
    const items = (await suggestionsForNode(w.ws, nodeId, { actor: w.owner }))!.suggestions[0]!.items;
    const accept = (i: number) => acceptSuggestionItems(w.ws, { actor: w.owner, suggestionId: saved.suggestionId!, itemIds: [items[i]!.id] });
    const now = async () => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [nodeId])).rows[0]!.markdown;
    await accept(first!);
    const written = await now();
    const at = written.lastIndexOf(was);
    await updateNode(w.ws, nodeId, { markdown: written.slice(0, at) + mine + written.slice(at + was.length) }, { actor: w.owner });
    expect((await accept(then!)).stale).toEqual([]);
    expect(await now()).toBe(end);
  });
});
