// Metamorphic tests of the server's two text engines (services/textSearch.ts): pgroonga and the portable ILIKE engine.
// A metamorphic test needs no model of the right answer: it checks a relation between the answers to related queries
// (helpers/metamorphic.ts in @onden/markdown; the corpus and the relations: helpers/searchMetamorphic.ts, which the
// frontend's searchPrefix.metamorphic test reads too, for the on-device engine and for the app's routing).
//
//   MR-S1  a shorter query finds at least what the longer one found — every prefix of a fragment, down to ONE grapheme
//   MR-S2  a one-grapheme query's answer depends on what the text holds, not on which class the grapheme is in
//
// Here the engine is `searchNodes` (the service the route calls); the whole path from a client is covered by the
// frontend test (engine (d) there).
//
// pgroonga reliably finds runs of Han characters and WHOLE Latin / digit words only (searchUnicode.integration.property.test.ts).
// A prefix that cuts a Latin word in half may legitimately not match, so this file asks `typable()` of EVERY prefix of the
// walk and skips the case ("not typable for pgroonga") when one fails; the relation is not weakened for the portable engine.
// The class weights favour Han for pgroonga so that enough cases can compare; the skip share is bounded by the runner.
//
// Notes are made through createNote (titles are stored in NFC, as the app does) and the derived work is awaited
// (awaitAllDispatchers) before anything is searched.
//
// Needs a database whose name ends in _test. The pgroonga test needs the extension: it skips by name on PGlite
// (needsPgroonga); the portable test runs on both.

import { afterEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";
import { isTestDatabase } from "../helpers/testDatabase.js";
import { needsPgroonga } from "../helpers/pgliteSkips.js";
import { metamorphic } from "../../../../markdown/src/test/helpers/metamorphic.js";
import {
  prefixCases, GRAPHEME_CLASSES, shorterFindsAtLeastWhatLongerFound, oneGraphemeIgnoresItsClass, withSwap, newCoverage, describeCoverage, exactIndices, spelled, graphemesOf,
  type SearchNote, type SearchWorld, type PrefixCase,
} from "../../../../markdown/src/test/helpers/searchMetamorphic.js";
import { createNote } from "../../services/noteCreate.js";
import { searchNodes } from "../../services/nodeSearch.js";
import { resetTextSearchEngineChoice } from "../../services/textSearch.js";
import { awaitAllDispatchers } from "../../services/dispatcherQueue.js";
import { freshWorkspace } from "../helpers/roundTripWorld.js";
import { asPgroongaReads, NOT_WORD, typable } from "../helpers/pgroongaWords.js";
import { SEARCH_SYNTAX_PREFIXES } from "../helpers/searchSyntaxPrefixes.js";
import { q, withTransaction } from "../../db.js";

// A small table is read by the planner with a plain scan, which matches like a substring search; the pgroonga
// engine is asked through its index (the pool's sessions start with enable_seqscan off; see searchUnicode).
vi.hoisted(() => { process.env.PGOPTIONS = "-c enable_seqscan=off"; });

const enabled = isTestDatabase();
const TIMEOUT = 60 * 60_000;

type Engine = "pgroonga" | "portable";

async function openWorld(engine: Engine, notes: SearchNote[]): Promise<SearchWorld> {
  process.env.ONDEN_SEARCH_ENGINE = engine;
  resetTextSearchEngineChoice();
  const { ws, actor } = await freshWorkspace(`mr-${engine}`);
  const ids: string[] = [];
  for (const note of notes) ids.push((await createNote({ actor, workspaceId: ws, title: note.title, markdown: note.body, event: { uiContext: "test.metamorphic" } })).node.id);
  await awaitAllDispatchers();
  return {
    // Fewer notes than the limit (30), so it cannot truncate; its own behaviour is an ordinary test (see the frontend file).
    // The engine is chosen again per query: two worlds (one per engine) can be open at once.
    search: async (query) => {
      process.env.ONDEN_SEARCH_ENGINE = engine;
      resetTextSearchEngineChoice();
      return (await searchNodes(ws, query, actor, 30)).map((hit) => ({ index: ids.indexOf(hit.id), source: "server" as const }));
    },
  };
}

afterEach(() => { delete process.env.ONDEN_SEARCH_ENGINE; resetTextSearchEngineChoice(); });

/** The portable engine reads a query as all-precomposed or all-decomposed; text that mixes both spellings inside one word (ñ decomposed next to ô precomposed) is found by neither. */
const MIXED = "text that mixes precomposed and decomposed spellings inside one word (documented)";
const mixedSpelling = (text: string): boolean => text !== text.normalize("NFC") && text !== text.normalize("NFD");
const NOT_TYPABLE = "not typable for pgroonga";

describe.skipIf(!enabled)("a shorter query finds at least what the longer one found (server engines)", () => {
  it("MR-S1 portable engine (ILIKE): every prefix of a fragment, down to one grapheme", async () => {
    const coverage = newCoverage();
    await metamorphic({
      name: "MR-S1 portable", source: prefixCases(),
      setup: (input: PrefixCase) => openWorld("portable", input.notes),
      relation: (world, input) => shorterFindsAtLeastWhatLongerFound(world, input, { coverage, whyNothing: (fragment) => (mixedSpelling(fragment) ? MIXED : null) }),
      minCompared: 0.9, skipShare: { [MIXED]: 0.06, "the whole fragment found nothing": 0.03 },
    });
    process.stdout.write(`${describeCoverage(coverage)}\n`);
    expect(coverage.bodyOnlyExpected, "the runs must have asked one-grapheme queries that only a body match can answer").toBeGreaterThan(0);
  }, TIMEOUT);

  it("MR-S2 portable engine: a one-grapheme query does not depend on the grapheme's class", async () => {
    await metamorphic({
      name: "MR-S2 portable", source: prefixCases({ swapFrom: GRAPHEME_CLASSES.filter((name) => name !== "nfd") }),
      setup: (input: PrefixCase) => openWorld("portable", [...input.notes, ...withSwap(input.notes, input.fragment[0]!, input.swap)]),
      relation: (world, input) => oneGraphemeIgnoresItsClass(world, input),
      minCompared: 0.85, skipShare: { "the swap grapheme is already in the corpus": 0.02, "neither grapheme was found": 0.1 },
    });
  }, TIMEOUT);

  // Han-heavy: pgroonga finds runs of Han characters reliably, so these are the cases that can compare.
  it.skipIf(needsPgroonga)("MR-S1 pgroonga engine: every prefix of a fragment that is typable, down to one grapheme", async () => {
    const coverage = newCoverage();
    await metamorphic({
      name: "MR-S1 pgroonga", source: prefixCases({ classWeights: { han: 12, hanExtB: 6 } }),
      setup: (input: PrefixCase) => openWorld("pgroonga", input.notes),
      relation: (world, input) => shorterFindsAtLeastWhatLongerFound(world, input, { coverage, untypable: (prefix, home) => (typable(prefix, home) ? null : NOT_TYPABLE) }),
      minCompared: 0.25, skipShare: { [NOT_TYPABLE]: 0.7, "the whole fragment found nothing": 0.05 },
    });
    process.stdout.write(`${describeCoverage(coverage)}\n`);
    // The one-grapheme step must really have been compared on pgroonga for Han (BMP: 1 UTF-16 unit; Extension B: 2), not skipped by typable().
    expect((coverage.byClass["han/1u"] ?? 0) + (coverage.byClass["hanExtB/2u"] ?? 0), "one-grapheme Han queries compared on pgroonga").toBeGreaterThan(0);
  }, TIMEOUT);

  // Only Han on both sides: what a single Latin letter or digit finds depends on the query plan (the fixed example below), so the
  // same grapheme in the same place can give another answer than a Han one would (first real-Postgres run, PROPS_SEED=20261023). What is left is the comparison that crosses the "length 2" boundary:
  // a BMP Han character (1 UTF-16 unit) against one of Extension B (2 units).
  const oneHan = (g: string): boolean => /^\p{Script=Han}$/u.test(g);
  it.skipIf(needsPgroonga)("MR-S2 pgroonga engine: a one-character Han query does not depend on which Han block the character is in", async () => {
    await metamorphic({
      name: "MR-S2 pgroonga", source: prefixCases({ classWeights: { han: 12, hanExtB: 6 }, swapFrom: ["han", "hanExtB"] }),
      setup: (input: PrefixCase) => openWorld("pgroonga", [...input.notes, ...withSwap(input.notes, input.fragment[0]!, input.swap)]),
      relation: (world, input) => oneGraphemeIgnoresItsClass(world, input, { untypable: (g) => (oneHan(g) ? null : NOT_TYPABLE) }),
      minCompared: 0.45, skipShare: { [NOT_TYPABLE]: 0.5, "the swap grapheme is already in the corpus": 0.05, "neither grapheme was found": 0.1 },
    });
  }, TIMEOUT);

  // Fixed examples of "one grapheme is answered": a Han character as a whole title and inside longer text; one or two Latin
  // letters or digits inside a longer word, the same as the portable engine under both query plans; and every typed prefix of
  // query syntax answers instead of being a syntax error. (Measured for Han only; emoji, kana and Hangul are not yet.)
  it.skipIf(needsPgroonga)("pgroonga: one grapheme, short Latin terms under both plans, and typed query syntax are all answered", async () => {
    const corpus = [{ title: "筆", body: "" }, { title: "筆筆", body: "" }, { title: "筆\u{20000}\u{20000}筆", body: "" }, { title: "qq", body: "" }, { title: "q\u{20000}\u{20000}q", body: "" }, { title: "x", body: "quick brown" }, { title: "y", body: "a7b 77" }, { title: "哈哈哈好", body: "" }];
    const world = await openWorld("pgroonga", corpus);
    const portable = await openWorld("portable", corpus);
    expect(exactIndices(await world.search("筆"))).toEqual(new Set([0, 1, 2]));
    const underPlan = (seqscan: boolean, query: string) => withTransaction(async () => {
      await q(`SET LOCAL enable_seqscan = ${seqscan ? "on" : "off"}`);
      return exactIndices(await world.search(query));
    });
    // 哈哈好 in 哈哈哈好: a term that follows a repeat of its own start.
    for (const query of ["q", "u", "7", "qu", "77", "ic", "哈哈好"]) {
      const expected = exactIndices(await portable.search(query));
      expect(expected.size, query).toBeGreaterThan(0);
      expect(await underPlan(false, query), `${query}, index plan`).toEqual(expected);
      expect(await underPlan(true, query), `${query}, scan plan`).toEqual(expected);
    }
    for (const query of SEARCH_SYNTAX_PREFIXES) await expect(world.search(query), JSON.stringify(query)).resolves.toBeDefined();
  }, TIMEOUT);

  // ── fixed example: the portable engine reads NFD and NFC as the same text (the device's own index always did) ──
  it("portable engine: text stored decomposed (NFD) and precomposed (NFC) is found by either spelling", async () => {
    const world = await openWorld("portable", [{ title: "decomposed", body: "e\u0301e\u0301筆" }, { title: "precomposed", body: "\u00E9\u00E9筆" }]);
    expect(exactIndices(await world.search("e\u0301")), "typed decomposed").toEqual(new Set([0, 1]));
    expect(exactIndices(await world.search("\u00E9")), "typed precomposed").toEqual(new Set([0, 1]));
  }, TIMEOUT);

  // ── differential: pgroonga and the portable engine ──

  // For a typable query (a run of Han characters, or a whole Latin word), the exact set is the same, except the differences below.
  // `finds`: the only engine that finds the note. Every note the two answers differ in must be explained by one of these.
  const DIFFERENCES: Array<{ id: string; reason: string; finds: "pgroonga" | "portable"; explains: (query: string, text: string) => boolean }> = [{
    id: "latin-inside-a-longer-word", finds: "portable",
    reason: "pgroonga matches whole tokens, the portable engine any substring: a Latin query inside a longer word is found by the portable engine only.",
    explains: (query, text) => /^[A-Za-z0-9]+$/.test(query) && text.split(NOT_WORD).every((word) => word !== query),
  }, {
    id: "letters-and-digits-with-a-space-between", finds: "pgroonga",
    reason: "pgroonga reads letters and digits that touch as separate tokens that follow each other, and a space does not part two tokens: `a7` also finds `a 7` (#4137).",
    explains: (query, text) => {
      const pieces = query.match(/[A-Za-z]+|[0-9]+/g) ?? [];
      return pieces.length > 1 && pieces.join("") === query && !text.includes(query) && new RegExp(pieces.join("\\s*"), "i").test(text);
    },
  }];
  it.skipIf(needsPgroonga)("pgroonga and the portable engine answer the same exact set for a typable query, except for DIFFERENCES", async () => {
    let compared = 0, differing = 0;
    await fc.assert(fc.asyncProperty(prefixCases({ classWeights: { han: 12, hanExtB: 6 } }), async (input) => {
      const [pgroonga, portable] = [await openWorld("pgroonga", input.notes), await openWorld("portable", input.notes)];
      const home = input.notes[input.home.note]![input.home.field];
      for (let length = 1; length <= input.fragment.length; length++) {
        const query = input.fragment.slice(0, length).join("");
        if (!typable(query, home)) continue;
        const found = { pgroonga: exactIndices(await pgroonga.search(query)), portable: exactIndices(await portable.search(query)) };
        compared++;
        const differs = input.notes.map((_, at) => at).filter((at) => found.pgroonga.has(at) !== found.portable.has(at));
        if (differs.length === 0) continue;
        differing++;
        for (const at of differs) {
          const finds = found.pgroonga.has(at) ? "pgroonga" : "portable", text = asPgroongaReads(`${input.notes[at]!.title}\n${input.notes[at]!.body}`);
          expect(DIFFERENCES.some((difference) => difference.finds === finds && difference.explains(query, text)), `unlisted difference for ${spelled(query)} (${graphemesOf(query).length} graphemes): only ${finds} finds note ${at} of ${JSON.stringify(input.notes.map((n) => [spelled(n.title), spelled(n.body)]))}`).toBe(true);
        }
      }
    }), { seed: PROPS_SEED, numRuns: Math.min(PROPS_RUNS, 300) });
    process.stdout.write(`[differential] pgroonga vs portable: ${compared} queries compared, ${differing} differed\n`);
    expect(compared).toBeGreaterThan(0);
  }, TIMEOUT);
});
