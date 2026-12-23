// Property: the server's search (PGroonga, services/nodeSearch.ts) finds a note
// by any piece of its title or text — Chinese has no spaces to split words at —
// ignoring case, full-width vs half-width forms and NFC vs NFD, and its snippet
// highlights what was typed without cutting a character. Its answer is held to
// the same reference as the app's on-device index (frontend
// test/properties/localSearchUnicode.property.test.ts reads the same corpus).
// Generators: markdown/src/test/helpers/unicodeText.ts. Seed and run count from
// PROPS_SEED / PROPS_RUNS. Needs pgroonga: skips unless DATABASE_URL names a
// *_test database.

import { describe, expect, it, beforeAll, vi } from "vitest";
import fc from "fast-check";
import { isTestDatabase } from "../helpers/testDatabase.js";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";
import { graphemesOf, searchCorpus, searchFold, pieceOf, toFullwidth, hasLoneSurrogate } from "../../../../markdown/src/test/helpers/unicodeText.js";
import { dbDriver, pool } from "../../db.js";
import { searchNodes } from "../../services/nodeSearch.js";
import { freshWorkspace } from "../helpers/roundTripWorld.js";
import type { ActorCtx } from "../../types.js";
import { needsPgroonga } from "../helpers/pgliteSkips.js";
import { seedQ } from "../helpers/seedQ.js";
import { typable } from "../helpers/pgroongaWords.js";
import { pgroongaEngine } from "../../services/textSearch.js";

// A workspace of a few hundred notes is read by the planner with a plain scan, which matches like a
// substring search; a real one goes through the PGroonga index, whose tokenizer is different (see the
// findings below). These tests ask the index, whatever the table's size: the pool's sessions start with
// enable_seqscan off (libpq's PGOPTIONS, read when the pool connects).
vi.hoisted(() => { process.env.PGOPTIONS = "-c enable_seqscan=off"; });

const enabled = isTestDatabase();
const TIMEOUT = 20 * 60_000;
const CORPUS_SIZE = 120;
const corpus = searchCorpus(CORPUS_SIZE, PROPS_SEED);

describe.skipIf(!enabled)("server search finds Chinese and Unicode text (PGroonga)", () => {
  let ws = "";
  let actor: ActorCtx;
  const ids: string[] = [];

  beforeAll(async () => {
    ({ ws, actor } = await freshWorkspace("uni-search"));
    for (const [i, n] of corpus.entries()) {
      ids.push((await seedQ<{ id: string }>(
        `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
         VALUES ($1, 'manual', 'content', $2, $3, $4) RETURNING id::text`, [ws, n.title, `uni-${i}`, n.body])).rows[0]!.id);
    }
  });

  const search = (query: string) => searchNodes(ws, query, actor, 50);

  it("a piece of any title finds that note", async () => {
    await fc.assert(fc.asyncProperty(fc.nat(CORPUS_SIZE - 1), fc.nat(40), fc.integer({ min: 2, max: 8 }), async (at, from, length) => {
      const piece = pieceOf(corpus[at]!.title, from, length);
      fc.pre(typable(piece, corpus[at]!.title));
      const hits = await search(piece);
      if (hits.length < 50) expect(hits.map((h) => h.id), `title ${JSON.stringify(corpus[at]!.title)} piece ${JSON.stringify(piece)}`).toContain(ids[at]);
    }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
  }, TIMEOUT);

  it("a piece of any body finds that note and highlights it", async () => {
    await fc.assert(fc.asyncProperty(fc.nat(CORPUS_SIZE - 1), fc.nat(40), fc.integer({ min: 2, max: 8 }), async (at, from, length) => {
      const piece = pieceOf(corpus[at]!.body, from, length);
      fc.pre(typable(piece, corpus[at]!.body));
      const hits = await search(piece);
      if (hits.length >= 50) return;
      const hit = hits.find((h) => h.id === ids[at]);
      expect(hit, `body ${JSON.stringify(corpus[at]!.body)} piece ${JSON.stringify(piece)}`).toBeDefined();
      const snippet = hit!.snippet;
      if (!snippet) return;
      expect(hasLoneSurrogate(snippet.text)).toBe(false);
      expect(snippet.ranges.length, `snippet ${JSON.stringify(snippet)}`).toBeGreaterThan(0);
      for (const [s, e] of snippet.ranges) {
        // The typed text, widened to whole characters and no further (snippet.ts clusterRange): `一` before a joiner lights both.
        const shown = graphemesOf(snippet.text.slice(s, e));
        const where = `range ${s}-${e} of ${JSON.stringify(snippet.text)} for ${JSON.stringify(piece)}`;
        const holds = (part: string[]) => searchFold(part.join("")).includes(searchFold(piece));
        expect(hasLoneSurrogate(shown.join(""))).toBe(false);
        expect(holds(shown), where).toBe(true);
        expect(holds(shown.slice(1)) || holds(shown.slice(0, -1)), `${where} is wider than it`).toBe(false);
      }
    }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
  }, TIMEOUT);

  it("is blind to case, full-width forms and NFC / NFD in what is typed", async () => {
    await fc.assert(fc.asyncProperty(fc.nat(CORPUS_SIZE - 1), fc.nat(40), fc.integer({ min: 2, max: 8 }), fc.constantFrom("upper", "fullwidth", "halfwidth", "nfd"), async (at, from, length, how) => {
      const piece = pieceOf(corpus[at]!.title, from, length);
      fc.pre(typable(piece, corpus[at]!.title));
      const typed = { upper: piece.toUpperCase(), fullwidth: toFullwidth(piece), halfwidth: piece.normalize("NFKC"), nfd: piece.normalize("NFD") }[how];
      fc.pre(typable(typed));
      const hits = await search(typed);
      if (hits.length < 50) expect(hits.map((h) => h.id), `${how}: ${JSON.stringify(typed)} for title ${JSON.stringify(corpus[at]!.title)}`).toContain(ids[at]);
    }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
  }, TIMEOUT);

  // Current behaviour of the INDEX, kept as examples so a tokenizer change
  // shows here. The planner reads a small table by scanning it, which matches
  // like a substring search; a real workspace uses the index, so these force it
  // (enable_seqscan off) and ask the same predicate as nodeSearch.ts. The
  // on-device index (SQLite trigram + LIKE) is plain substring search and finds
  // both; listed in the PR for a decision.
  describe("where the server's index differs from a substring search (current behaviour)", () => {
    let id = "";
    beforeAll(async () => {
      id = (await seedQ<{ id: string }>(
        `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
         VALUES ($1, 'manual', 'content', $2, $3, $4) RETURNING id::text`, [ws, "括號〈【筆記】〉", "uni-findings", "專線無ri很工法"])).rows[0]!.id;
    });

    /** The notes of this workspace the PGroonga index answers for `text`. Refuses when the plan does not go through that index: any other index that leads with
     *  workspace_id gives the planner a way to read the workspace's rows and test `&@~` on each, which matches like a substring search, and these examples would
     *  then describe that search, not the index. */
    async function viaIndex(text: string): Promise<string[]> {
      const client = await pool.connect();
      const sql = `SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND (title &@~ $2 OR markdown &@~ $2)`;
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL enable_seqscan = off");
        const plan = (await client.query<{ "QUERY PLAN": string }>(`EXPLAIN ${sql}`, [ws, text])).rows.map((r) => r["QUERY PLAN"]).join("\n");
        // every index the plan reads is the text index (an Index Scan of another one, or a BitmapAnd with it, tests `&@~` on the rows that one gives)
        const indexes = [...plan.matchAll(/Index (?:Only )?Scan (?:using|on) (\w+)/g)].map((m) => m[1]);
        expect(indexes.length > 0 && indexes.every((i) => i === "content_nodes_pgroonga_idx"), `the search asks the PGroonga index only (${text}):\n${plan}`).toBe(true);
        const rows = await client.query<{ id: string }>(sql, [ws, text]);
        await client.query("ROLLBACK");
        return rows.rows.map((r) => r.id);
      } finally { client.release(); }
    }

    it.skipIf(needsPgroonga)("a piece starting inside a Latin word ('i很工') does not find the note; the whole word or the Chinese part does", async () => {
      expect(await viaIndex("i很工")).not.toContain(id);
      expect(await viaIndex("ri很工")).toContain(id);
      expect(await viaIndex("很工")).toContain(id);
    });

    // Found at PROPS_SEED=20261023 once the pieces were not limited to Chinese characters and whole Latin words.
    it.skipIf(needsPgroonga)("pieces with punctuation, an accented or Bopomofo letter next to a word, or a keycap emoji are not reliably found", async () => {
      const row = async (title: string, slug: string) => (await seedQ<{ id: string }>(
        `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
         VALUES ($1, 'manual', 'content', $2, $3, '') RETURNING id::text`, [ws, title, slug])).rows[0]!.id;
      const punct = await row("］！回𤋮5", "uni-f-punct");
      const mixed = await row("4ǖÅㄊǖz", "uni-f-mixed");
      const keycap = await row("Åｙ1️⃣ｃ布m兒", "uni-f-keycap");
      expect(await viaIndex("！回")).not.toContain(punct);
      expect(await viaIndex("回𤋮")).toContain(punct);
      expect(await viaIndex("Åㄊ")).not.toContain(mixed);
      expect(await viaIndex("ｙ1️⃣")).not.toContain(keycap);
      expect(await viaIndex("布m兒")).toContain(keycap);
    });

    it.skipIf(needsPgroonga)("a query of only punctuation ('〈【') is not reliable: it finds one note that has it and not another; the words beside it always do", async () => {
      // Found at seed 20261023: this title has 〈【 and the index does not return it for 〈【.
      const other = (await seedQ<{ id: string }>(
        `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
         VALUES ($1, 'manual', 'content', $2, $3, '') RETURNING id::text`, [ws, "：〈【𥉉又t有〉～🔥驫ㄨ", "uni-findings-2"])).rows[0]!.id;
      expect(await viaIndex("〈【")).not.toContain(other);
      expect(await viaIndex("𥉉又")).toContain(other);
      expect(await viaIndex("筆記")).toContain(id);
    });
  });
});

// The search reads the text a note SHOWS (services/textSearch.ts shownTextMatchSql: the stored body, or a merged view in note_shown_bodies, migration 255).
// Spelled so the text index still answers it: this asks the real query `pgroongaEngine.build` gives, on a workspace of a few thousand notes, with the
// projection empty and with rows. With sequential scans off (as the examples above) it refuses a plan that reads content_nodes any other way than through
// the text index and its primary key, or tests `&@` on content_nodes rows as a filter (the correlated spelling it replaced did: every note of the workspace
// was tested); with them on, a plan that reads content_nodes worse than the spelling before merged views. Runs where pgroonga is.
// Registered only on a real Postgres (as restoreScript.postgres and historyReadersMatchEvents do), not skipped: a plan of pgroonga's
// index has nothing to say on PGlite, which has neither the extension nor its index, so it is not a PGlite test that skips.
if (dbDriver === "postgres") describe.skipIf(!enabled)("a search over notes with merged views still goes through the text index (PGroonga)", () => {
  let big = "";
  const viewed: { shownHas: string; storedHas: string; neither: string } = { shownHas: "", storedHas: "", neither: "" };
  const NOTES = 3000;

  beforeAll(async () => {
    ({ ws: big } = await freshWorkspace("uni-search-plan"));
    await seedQ(`INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
                 SELECT $1, 'manual', 'content', 'note ' || g, 'plan-' || g, 'body number ' || g || ' 段落文字' FROM generate_series(1, ${NOTES}) g`, [big]);
    await seedQ(`ANALYZE content_nodes`);
  }, TIMEOUT);

  type PlanNode = { "Node Type": string; "Relation Name"?: string; "Index Name"?: string; "Index Cond"?: string; "Recheck Cond"?: string; Filter?: string; Plans?: PlanNode[] };
  const walk = (n: PlanNode): PlanNode[] => [n, ...(n.Plans ?? []).flatMap(walk)];

  /** The plan and the answer of the search's own match for `text` (or, `plain`, of the spelling before merged views: title or stored body), in a transaction
   *  rolled back. */
  async function searched(text: string, seqscan: "on" | "off", plain = false): Promise<{ nodes: PlanNode[]; plan: string; ids: string[] }> {
    const params: unknown[] = [big];
    const { match: shown } = pgroongaEngine.build("n", text, params);
    // only the match is run: the values `order` and `keywords` added have no placeholder in it
    params.length = Math.max(...[...shown.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    // every word in the title, or every word in the stored body
    const inColumn = (column: string) => `(${params.slice(1).map((_, at) => `${column} &@~ $${at + 2}`).join(" AND ")})`;
    const match = plain ? `(${inColumn("n.title")} OR ${inColumn("n.markdown")})` : shown;
    const sql = `SELECT n.id::text FROM content_nodes n WHERE n.workspace_id = $1 AND ${match}`;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL enable_seqscan = ${seqscan}`);
      const explained = (await client.query<{ "QUERY PLAN": [{ Plan: PlanNode }] }>(`EXPLAIN (FORMAT JSON) ${sql}`, params)).rows[0]!["QUERY PLAN"][0].Plan;
      const ids = (await client.query<{ id: string }>(sql, params)).rows.map((r) => r.id);
      await client.query("ROLLBACK");
      return { nodes: walk(explained), plan: JSON.stringify(explained, null, 1), ids };
    } finally { client.release(); }
  }

  /** content_nodes is read only through the text index (where `&@` is an Index Cond) and its primary key (the views' ids); a filter on its rows tests
   *  `&@` only behind `<> ALL` (the title of a note whose view does not match), never for every row. */
  function assertThroughTheIndex(r: { nodes: PlanNode[]; plan: string }): void {
    const onNotes = r.nodes.filter((n) => n["Relation Name"] === "content_nodes");
    expect(onNotes.length, r.plan).toBeGreaterThan(0);
    for (const n of onNotes) {
      expect(n["Node Type"], r.plan).not.toBe("Seq Scan");
      if (n["Index Name"]) expect(["content_nodes_pgroonga_idx", "content_nodes_pkey"], r.plan).toContain(n["Index Name"]);
      if (n.Filter?.includes("&@")) expect(n.Filter, r.plan).toContain("<> ALL");
    }
    const indexNodes = r.nodes.filter((n) => n["Index Name"]?.startsWith("content_nodes"));
    for (const n of indexNodes) expect(["content_nodes_pgroonga_idx", "content_nodes_pkey"], r.plan).toContain(n["Index Name"]);
    expect(indexNodes.some((n) => n["Index Name"] === "content_nodes_pgroonga_idx" && n["Index Cond"]?.includes("&@")), r.plan).toBe(true);
  }

  /** With sequential scans allowed the planner weighs the text index against reading the workspace's rows, a choice of its estimates that the spelling
   *  before merged views faces too: there the search must read content_nodes through nothing the plain spelling does not (the primary key aside), and
   *  through the text index whenever the plain spelling does. */
  async function assertNoWorseThanPlain(text: string, r: { nodes: PlanNode[]; plan: string }): Promise<void> {
    const before = await searched(text, "on", true);
    const indexesOf = (x: { nodes: PlanNode[] }) => new Set(x.nodes.filter((n) => n["Index Name"]?.startsWith("content_nodes")).map((n) => n["Index Name"]!));
    const seq = (x: { nodes: PlanNode[] }) => x.nodes.some((n) => n["Relation Name"] === "content_nodes" && n["Node Type"] === "Seq Scan");
    const was = indexesOf(before);
    for (const i of indexesOf(r)) if (i !== "content_nodes_pkey") expect(was.has(i), `${r.plan}\n-- before merged views:\n${before.plan}`).toBe(true);
    if (was.has("content_nodes_pgroonga_idx")) expect(indexesOf(r).has("content_nodes_pgroonga_idx"), `${r.plan}\n-- before merged views:\n${before.plan}`).toBe(true);
    if (!seq(before)) expect(seq(r), `${r.plan}\n-- before merged views:\n${before.plan}`).toBe(false);
  }

  it("the projection empty: only the text index and the primary key, `&@` an index condition", async () => {
    const r = await searched("number 1234", "off");
    assertThroughTheIndex(r);
    expect(r.ids.length).toBeGreaterThan(0);
    const free = await searched("number 1234", "on");
    await assertNoWorseThanPlain("number 1234", free);
    expect(free.ids).toEqual(r.ids);
  }, TIMEOUT);

  it("with merged views: still through the index, and the answer reads the view (found by its view, not by the stored body it replaces)", async () => {
    const pick = async (g: number) => (await seedQ<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND slug = $2`, [big, `plan-${g}`])).rows[0]!.id;
    viewed.shownHas = await pick(11);
    viewed.storedHas = await pick(12);
    viewed.neither = await pick(13);
    await seedQ(`UPDATE content_nodes SET markdown = 'the stored body says zanzibar' WHERE id = $1`, [viewed.storedHas]);
    for (const [id, shown] of [[viewed.shownHas, "the merged view says zanzibar"], [viewed.storedHas, "the merged view took it out"], [viewed.neither, "nothing here"]] as const) {
      await seedQ(`INSERT INTO sync_stamp_heads (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, value, parts)
                   VALUES ($1, 'content_nodes', $2, 'body', 'peer-node', 1, $3, 0, $4, 1)`, [big, id, Date.now(), shown]);
      await seedQ(`INSERT INTO note_shown_bodies (node_id, workspace_id, markdown, kind, head_row, head_origin, head_seq, head_content_hash)
                   VALUES ($1, $2, $3, 'merged', $4, 'peer-node', 1, '')`, [id, big, shown, id]); // the id twice: node_id is a uuid, head_row text
    }
    await seedQ(`ANALYZE note_shown_bodies`);
    for (const text of ["zanzibar", "number 1234"]) {
      const r = await searched(text, "off");
      assertThroughTheIndex(r);
      const free = await searched(text, "on");
      await assertNoWorseThanPlain(text, free);
      expect(free.ids, text).toEqual(r.ids);
    }
    expect((await searched("zanzibar", "off")).ids).toEqual([viewed.shownHas]);
    expect((await searched("number 1234", "off")).ids.length).toBeGreaterThan(0);
  }, TIMEOUT);
});
