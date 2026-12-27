// Migration 328: the words of a new or much longer huge note are written and taken back before the note itself, so the text index does not take
// seconds (or minutes) to take them a second time. It rests on Groonga behaviour that is not documented, so it is measured here:
// each time bound compares against the same write with the warming switched off, on fresh words, and the search results and scores
// of warmed and unwarmed notes are compared. `onden.fulltext_warming = 'on'` is the trigger's own "I am the warming" mark: a
// transaction that sets it writes without warming, which is the control. Every test runs on PGlite too, where there is no PGroonga
// and the warming must write nothing.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, q, withTransaction } from "../db.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { needsPgroonga } from "./helpers/pgliteSkips.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";

const workspaces: string[] = [];
async function workspace(): Promise<string> {
  const { rows } = await q(`INSERT INTO workspaces (name, slug) VALUES ('warm', $1) RETURNING id`, [`warm-${randomUUID()}`]);
  const id = String(rows[0]!.id);
  workspaces.push(id);
  return id;
}

/** Runs `sql` with or without the warming, and answers how long it took and the first row. */
async function write(warm: boolean, sql: string, params: unknown[]): Promise<{ ms: number; id: string }> {
  return withTransaction(async () => {
    if (!warm) await q(`SET LOCAL onden.fulltext_warming = 'on'`);
    const started = performance.now();
    const { rows } = await q(sql, params);
    return { ms: performance.now() - started, id: String(rows[0]?.id) };
  });
}

const insertNote = (warm: boolean, ws: string, title: string, markdown: string) => write(warm,
  `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
   VALUES ($1, 'system', 'content', $2, $3, $4) RETURNING id`, [ws, title, randomUUID(), markdown]);
const editNote = (warm: boolean, id: string, line: string) => write(warm,
  `UPDATE content_nodes SET markdown = markdown || $2 WHERE id = $1 RETURNING id`, [id, `\n${line}`]);

/** Letters only, in the order of the digits they stand for, so that each word is one token of the index. */
const letters = (digits: string) => digits.replace(/\d/g, (d) => "ghijklmnop"[Number(d)]!);
/** Letters nobody has used before, so every run measures words the index has not seen. */
const salt = () => letters(randomUUID().replace(/-/g, "")).slice(0, 8);
/** `n` different words in ascending order, the shape that was slow (a log, a list of serial numbers). */
const sortedWords = (n: number) => { const s = salt(); return Array.from({ length: n }, (_, i) => `${s}${letters(String(i).padStart(7, "0"))}`).join("\n"); };

/** Every table's row count: what a write leaves behind. */
async function rowCounts(): Promise<Record<string, number>> {
  const { rows } = await q(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`);
  const counts: Record<string, number> = {};
  for (const t of rows.map((row) => String(row.t))) counts[t] = Number((await q(`SELECT count(*) AS n FROM "${t}"`)).rows[0].n);
  return counts;
}
/** The structure log's sequence: the throwaway row takes numbers from it and the rollback does not give them back, so this is how
 *  far writes went, taken back or not. */
const logNumber = async () => Number((await q(`SELECT coalesce(last_value, 0) AS n FROM pg_sequences WHERE sequencename = 'structure_log_id_seq'`)).rows[0]!.n);
const numbersTaken = async (run: () => Promise<unknown>) => { const before = await logNumber(); await run(); return (await logNumber()) - before; };
const added = async (run: () => Promise<unknown>) => {
  const before = await rowCounts();
  await run();
  const after = await rowCounts();
  return Object.fromEntries(Object.entries(after).map(([t, n]) => [t, n - before[t]!]).filter(([, n]) => n !== 0));
};

describe.skipIf(!isTestDatabase())("the warming before a huge note is saved (migration 328)", () => {
  beforeAll(async () => { await migrate(); });
  afterAll(async () => { await withTransaction(() => q(`DELETE FROM content_nodes WHERE workspace_id = ANY($1::uuid[])`, [workspaces])); });

  it("leaves no row, history or sync record that the same write without it would not leave", async () => {
    const [plain, warmed] = [await workspace(), await workspace()];
    const text = sortedWords(3500), line = "one more line";
    const run = (warm: boolean, ws: string) => added(async () => {
      const { id } = await insertNote(warm, ws, "t", text);
      await editNote(warm, id, line);
      await write(warm, `INSERT INTO node_attributes (workspace_id, node_id, key, value) VALUES ($1, $2, 'pdf_text', $3) RETURNING id`,
        [ws, id, JSON.stringify({ p1: text })]);
    });
    const without = await run(false, plain);
    expect(await run(true, warmed)).toEqual(without);
    expect(without.content_nodes).toBe(1);
  }, 60_000);

  it("takes a sorted word list again much faster with PGroonga (a new note, a first save, a large paste), and writes nothing extra without it", async () => {
    const ws = await workspace();
    const measure = async (warm: boolean) => {
      const edited = await insertNote(warm, ws, "t", sortedWords(10_000));
      const edit = (await editNote(warm, edited.id, "more")).ms;
      // every word twice in one note: the second time is inside the first save
      const words = sortedWords(10_000);
      const first = (await insertNote(warm, ws, "t", `${words}\n${words}`)).ms;
      // a short note a long list is pasted into (the row is written again in the same statement, so the paste itself pays)
      const short = await insertNote(warm, ws, "t", "short");
      const paste = (await editNote(warm, short.id, sortedWords(10_000))).ms;
      return { edit, first, paste };
    };
    if (needsPgroonga) {
      const text = sortedWords(3500);
      expect(await numbersTaken(() => insertNote(true, ws, "t", text))).toBe(await numbersTaken(() => insertNote(false, ws, "t", text)));
      return;
    }
    // Warmed first: without the warming the first run is the slower one, so this order cannot pass by luck.
    const fast = await measure(true), slow = await measure(false);
    for (const kind of ["edit", "first", "paste"] as const) {
      expect(fast[kind], `${kind}: ${Math.round(fast[kind])} ms warmed, ${Math.round(slow[kind])} ms not`).toBeLessThan(slow[kind] / 3);
    }
  }, 120_000);

  it("writes nothing extra for an ordinary save of a huge note or of its PDF text", async () => {
    const ws = await workspace();
    const text = sortedWords(3500);
    const { id } = await insertNote(true, ws, "t", text);
    // As the server writes an attribute (services/attributeChange.ts): an upsert, whose INSERT trigger sees every save.
    const save = (warm: boolean, value: string) => write(warm,
      `INSERT INTO node_attributes (workspace_id, node_id, key, value) VALUES ($1, $2, 'pdf_text', $3)
       ON CONFLICT (node_id, key) DO UPDATE SET value = EXCLUDED.value RETURNING id`, [ws, id, JSON.stringify({ p1: value })]);
    await save(true, text);
    for (const saved of [
      (warm: boolean) => editNote(warm, id, "one more line"),
      (warm: boolean) => write(warm, `UPDATE content_nodes SET title = 'renamed' WHERE id = $1 RETURNING id`, [id]),
      (warm: boolean) => save(warm, `${text}\nmore`),
    ]) {
      expect(await numbersTaken(() => saved(true))).toBe(await numbersTaken(() => saved(false)));
    }
  }, 60_000);

  it("does the same for the text of a note's PDF pages, new or grown", async () => {
    const ws = await workspace();
    const put = (warm: boolean, id: string, value: string) => write(warm,
      `INSERT INTO node_attributes (workspace_id, node_id, key, value) VALUES ($1, $2, 'pdf_text', $3)
       ON CONFLICT (node_id, key) DO UPDATE SET value = EXCLUDED.value RETURNING id`, [ws, id, JSON.stringify({ p1: value })]);
    const measure = async (warm: boolean, count: number) => {
      const made = await insertNote(warm, ws, "pdf", "");
      const words = sortedWords(count);
      await put(warm, made.id, words);
      const edit = (await put(warm, made.id, `${words}\nmore`)).ms;
      const short = await insertNote(warm, ws, "pdf", "");
      await put(warm, short.id, "short");
      // the save after the one that grew it: an attribute is not rewritten within the statement, as a note's row is
      const more = sortedWords(count);
      await put(warm, short.id, more);
      const grown = (await put(warm, short.id, `${more}\nmore`)).ms;
      return { edit, grown };
    };
    if (needsPgroonga) {
      expect(await numbersTaken(() => measure(true, 3500))).toBe(await numbersTaken(() => measure(false, 3500)));
      return;
    }
    const fast = await measure(true, 10_000), slow = await measure(false, 10_000);
    for (const kind of ["edit", "grown"] as const) {
      expect(fast[kind], `${kind}: ${Math.round(fast[kind])} ms warmed, ${Math.round(slow[kind])} ms not`).toBeLessThan(slow[kind] / 3);
    }
  }, 120_000);

  it("finds the same notes with the same scores, for Chinese, English and mixed queries", async () => {
    const [plain, warmed] = [await workspace(), await workspace()];
    const s = salt();
    const chinese = "行程排程死結同步筆記資料庫索引搜尋效能使用者權限事件交易復原備份匯入匯出白板手寫任務日記標籤".split("");
    const english = ["deadlock", "mutex", "scheduler", "semaphore", "called", "when", "user@example", "foo.bar", "C++", "2026-12-24", "100%"];
    let seed = (Math.abs(PROPS_SEED) % 2147483646) + 1;
    const pick = <T>(list: T[]): T => list[(seed = (seed * 48271) % 2147483647) % list.length]!;
    const run = (length: number) => Array.from({ length }, () => pick(chinese)).join("");
    // Each note: prose in both languages and enough different words of its own that it is warmed.
    const notes = Array.from({ length: 4 }, (_, n) => ({
      title: `${run(4)} ${pick(english)} note${n}`,
      markdown: [
        ...Array.from({ length: 300 }, () => `${run(6)} ${pick(english)} ${run(3)}${pick(english)}，${pick(english)} ${pick(english)}`),
        ...Array.from({ length: 3200 }, (_, i) => `${s}${"abcd"[n]}${letters(String(i).padStart(6, "0"))}`),
      ].join("\n"),
    }));
    const queries = new Set<string>();
    const text = notes.map((note) => note.markdown).join("\n");
    // What a throwaway row could change although it is never found: the index looks for the start of a word only when no whole word or
    // phrase matches, and a taken-back row still counts for that. So: digits that are whole words only in a title, one letter or digit,
    // the start of a word, and two words next to each other that no note holds.
    const word = (n: number, i: number) => `${s}${"abcd"[n]}${letters(String(i).padStart(6, "0"))}`;
    for (const always of ["0", "1", "2", "3", "a", "n", "note", "20", s, `${s}a`, `${word(0, 2)} ${word(0, 1)}`, `${word(1, 9)} ${word(1, 9)}`, `${word(2, 5)} ${word(2, 3)}`]) queries.add(always);
    while (queries.size < 260) {
      const at = pick(Array.from({ length: 997 }, (_, i) => i)) * 13 % (text.length - 20);
      const cut = text.slice(at, at + 1 + pick([1, 2, 3, 4, 6, 9])).trim();
      if (cut) queries.add(cut);
      // and two whole words of the notes, which the index always finds: a cut in the middle of an English word mostly finds nothing
      for (const from of [at, text.length - 1 - at]) queries.add(text.slice(text.lastIndexOf("\n", from) + 1).split(/[\s，]+/, 1)[0]!);
      queries.add(pick([pick(english), run(2), `${run(2)} ${pick(english)}`, `${s}${pick(["a", "b"])}${letters(`000${pick([1, 2, 3])}${pick([0, 5])}0`)}`]));
    }
    const answers = async (ws: string) => withTransaction(async () => {
      // Through the index, as on a large table: a row-by-row plan would not ask it.
      await q(`SET LOCAL enable_seqscan = off`);
      const found: Record<string, unknown> = {};
      for (const query of queries) {
        // As the server asks: a quoted phrase of PGroonga, or the substring of the portable engine (services/textSearch.ts).
        const value = needsPgroonga ? `%${query.replace(/[\\%_]/g, "\\$&")}%` : `"${query.replace(/["\\]/g, "\\$&")}"`;
        found[query] = (await q(needsPgroonga
          ? `SELECT title FROM content_nodes WHERE workspace_id = $1 AND (title ILIKE $2 OR markdown ILIKE $2) ORDER BY title`
          : `SELECT title, pgroonga_score(tableoid, ctid) AS score FROM content_nodes
              WHERE workspace_id = $1 AND (title &@~ $2 OR markdown &@~ $2) ORDER BY title`, [ws, value])).rows;
      }
      return found;
    });

    for (const note of notes) await insertNote(false, plain, note.title, note.markdown);
    const before = await answers(plain);
    for (const note of notes) await insertNote(true, warmed, note.title, note.markdown);
    expect(await answers(warmed)).toEqual(before);
    expect(await answers(plain)).toEqual(before);
    expect(Object.values(before).filter((rows) => (rows as unknown[]).length > 0).length).toBeGreaterThan(queries.size / 2);
  }, 120_000);
});
