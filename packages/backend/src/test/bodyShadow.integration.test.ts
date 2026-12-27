// The Eg-walker shadow mode (services/bodyShadow, migration 322; docs/architecture/proposals/eg-walker-step2-2026-12-20.md §4 batches 1 and 2):
//   batch 1  every row of the edit log is checked once; a row made wrong on purpose is counted;
//   batch 2  a save that merged two writers' texts is worked out later as the paragraph merge would (services/noteMerge, switched on): equal where the two
//            ways must agree, different where they are known not to, every reason it cannot be has its code, and nothing here changes what a save stores
//            or can fail it.
// Each node is a database of its own (helpers/stampedWorld.ts openNode).
// realPostgresAlso: the save's statement catches its own errors in a PL/pgSQL block, and the recursive walk is run by the server's planner
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { pool, q } from "../db.js";
import { attempted } from "../services/bodyShadow/attempt.js";
import { bodyShadowReport, noteSaveMerge, runBodyShadow } from "../services/bodyShadow/index.js";
import { seedFrom } from "./helpers/propsConfig.js";
import { needsSecondConnection } from "./helpers/pgliteSkips.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { sha256Hex } from "../utils.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { random } from "./helpers/replayHistories.js";
import { buildSourceWorld, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });
async function inWorld(name: string, run: (world: SourceWorld) => Promise<void>): Promise<void> {
  const n = await openNode(name);
  open.push(n);
  const world = await buildSourceWorld(n);
  // the world's own saves are not this file's
  await onNode(n, async () => { await q(`DELETE FROM body_shadow_merges`); await run(world); });
}

type Merge = {
  writer_key: string | null; head_hash: string; outcome: string | null; source: string | null; same: boolean | null; same_block: boolean | null;
  jia_conflict: boolean; jia_unpaired: boolean | null; yi_unpaired: boolean | null; jia_hash: string | null; yi_hash: string | null; attempts: number;
};
const mergesOf = async (noteId: string): Promise<Merge[]> => (await q<Merge>(`SELECT * FROM body_shadow_merges WHERE note_id = $1 ORDER BY id`, [noteId])).rows;
const bodyOf = async (noteId: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [noteId])).rows[0]!.markdown;

const newNote = async (world: SourceWorld, markdown: string) =>
  (await world.call("POST", "/api/nodes", { id: randomUUID(), title: "Note", markdown, space_id: world.spaceA })).id as string;
const save = (world: SourceWorld, id: string, markdown: string, base?: string, extra: Record<string, unknown> = {}) =>
  world.call("PATCH", `/api/nodes/${id}`, { markdown, ...(base === undefined ? {} : { base_markdown: base }), ...extra });

/** A note where someone else saved `server` and then a writer who still held `base` saves `writer`. */
async function merged(world: SourceWorld, base: string, server: string, writer: string): Promise<string> {
  const id = await newNote(world, base);
  await save(world, id, server);
  await save(world, id, writer, base);
  return id;
}
const replayed = async (id: string): Promise<Merge> => {
  await runBodyShadow();
  const rows = await mergesOf(id);
  return rows.at(-1)!;
};

const BASE = "alpha one\n\nbravo two\n\ncharlie three";

describe.skipIf(!isTestDatabase())("a merged save is set beside what the paragraph merge would give", () => {
  it("edits of different paragraphs: the same text; the save stores what it stored before", async () => {
    await inWorld("shadow-same", async (world) => {
      const id = await merged(world, BASE, BASE.replace("alpha", "ALPHA"), BASE.replace("three", "THREE"));
      expect(await bodyOf(id)).toBe("ALPHA one\n\nbravo two\n\ncharlie THREE");
      expect(await mergesOf(id), "waiting until the background pass").toMatchObject([{ outcome: null, attempts: 0 }]);
      expect(await replayed(id)).toMatchObject({ outcome: "computed", same: true, same_block: false, jia_conflict: false, source: "paragraph", jia_unpaired: false, yi_unpaired: false });
    });
  }, 300_000);

  it("different sentences of one line: both keep the writer's line, a conflict for both", async () => {
    await inWorld("shadow-one-line", async (world) => {
      const base = "First sentence here. Second sentence here.\n\nAnother paragraph.";
      const id = await merged(world, base, base.replace("First", "Opening"), base.replace("Second", "Closing"));
      expect(await bodyOf(id), "what people see is the merge as it was").toBe(base.replace("Second", "Closing"));
      const row = await replayed(id);
      expect(row).toMatchObject({ outcome: "computed", same: true, same_block: true, jia_conflict: true, yi_hash: sha256Hex(base.replace("Second", "Closing")) });
    });
  }, 300_000);

  it("different lines of one paragraph: merged by lines, a conflict by paragraphs, recorded as different", async () => {
    await inWorld("shadow-different", async (world) => {
      const base = "first line\nsecond line\n\nAnother paragraph.";
      const id = await merged(world, base, base.replace("first", "FIRST"), base.replace("second", "SECOND"));
      expect(await bodyOf(id)).toBe("FIRST line\nSECOND line\n\nAnother paragraph.");
      const row = await replayed(id);
      expect(row).toMatchObject({ outcome: "computed", same: false, same_block: true, jia_conflict: false,
        jia_hash: sha256Hex("FIRST line\nSECOND line\n\nAnother paragraph."), yi_hash: sha256Hex(base.replace("second", "SECOND")) });
    });
  }, 300_000);

  it("a code block two writers fenced differently: the paragraph merge takes one writer's block whole", async () => {
    await inWorld("shadow-fences", async (world) => {
      const id = await merged(world, "```\ncode\n```", "~~~\ncode\n~~~", "````\ncode\n````");
      expect(await replayed(id)).toMatchObject({ outcome: "computed", same_block: true, jia_unpaired: false, yi_unpaired: false, yi_hash: sha256Hex("````\ncode\n````") });
    });
  }, 300_000);

  it("random saves of different paragraphs: always the same text, never one paragraph", async () => {
    const next = random(seedFrom("SHADOW_SEED"));
    await inWorld("shadow-random", async (world) => {
      for (let round = 0; round < 8; round++) {
        const paragraphs = Array.from({ length: 6 }, (_, i) => `paragraph ${i} of round ${round}`);
        const owner = paragraphs.map(() => next(3)); // 0: untouched, 1: the other writer, 2: this one
        owner[next(3)] = 1;
        owner[3 + next(3)] = 2;
        const edit = (who: number) => paragraphs.map((p, i) => (owner[i] === who ? `${p} ${"x".repeat(1 + next(5))}by ${who}` : p)).join("\n\n");
        const base = paragraphs.join("\n\n");
        const id = await merged(world, base, edit(1), edit(2));
        expect(await replayed(id), `round ${round}`).toMatchObject({ outcome: "computed", same: true, same_block: false, jia_conflict: false });
      }
    });
  }, 300_000);

  it("a save that is not a merge leaves no row: nobody else saved, a title alone, the same text twice", async () => {
    await inWorld("shadow-no-merge", async (world) => {
      const id = await newNote(world, BASE);
      await save(world, id, `${BASE}!`, BASE);
      await world.call("PATCH", `/api/nodes/${id}`, { title: "Renamed", markdown: BASE, base_markdown: BASE });
      await save(world, id, `${BASE}!`, BASE);
      expect(await mergesOf(id)).toEqual([]);
    });
  }, 300_000);
});

describe.skipIf(!isTestDatabase())("why a merge cannot be compared, one code each", () => {
  it("parent_latest, by_lines, not_saved; a save needs only its three texts, so what the edit log cannot replay is compared all the same", async () => {
    await inWorld("shadow-reasons", async (world) => {
      const latest = await merged(world, BASE, BASE.replace("alpha", "ALPHA"), BASE.replace("three", "THREE"));
      await save(world, latest, `${BASE}\n\nnew`, "a text no version ever held");
      expect((await replayed(latest)).outcome).toBe("parent_latest");

      // the text comes back to what it was: two versions hold it, and a save found by its text may have taken the wrong one
      const guessed = await newNote(world, BASE);
      await save(world, guessed, `${BASE}?`);
      await save(world, guessed, BASE);
      await save(world, guessed, BASE.replace("alpha", "ALPHA"));
      await save(world, guessed, BASE.replace("three", "THREE"), BASE);
      expect((await replayed(guessed)).outcome).toBe("computed");

      const onPath = await merged(world, BASE, BASE.replace("alpha", "ALPHA"), BASE.replace("three", "THREE"));
      const mergedText = await bodyOf(onPath);
      await save(world, onPath, BASE.replace("bravo", "BRAVO"), BASE);
      // the server's text is itself a merge: nothing is replayed through it
      expect((await replayed(onPath))).toMatchObject({ outcome: "computed", same: true });
      // made ON a merged version
      const after = await bodyOf(onPath);
      await save(world, onPath, after.replace("one", "ONE"));
      await save(world, onPath, after.replace("two", "TWO"), after);
      expect(mergedText).not.toBe(after);
      expect((await replayed(onPath)).outcome).toBe("computed");

      // paragraphs that were moved are carried, by one side or by both; where one would be held more often than any version has it, people would get
      // the lines' merge, and that answer is the one recorded
      const moved = await merged(world, BASE, BASE.replace("charlie", "CHARLIE"), "bravo two\n\nalpha one\n\ncharlie three");
      expect(await replayed(moved)).toMatchObject({ outcome: "computed" });
      const crossed = await merged(world, BASE, "charlie three\n\nalpha one\n\nbravo two", "bravo two\n\nalpha one\n\ncharlie three");
      expect(await replayed(crossed)).toMatchObject({ outcome: "computed" });
      const twice = await merged(world, BASE, `${BASE}\n\nalpha one`, "alpha one\n\ncharlie three\n\nbravo two\n\nalpha one");
      const byLines = await replayed(twice);
      expect(byLines).toMatchObject({ outcome: "by_lines" });
      expect(byLines.yi_hash).toMatch(/^[0-9a-f]{64}$/);

      // the merge stores nothing only when the note's history already holds the text sent (else that text is kept as a version: nodeUpdate.ts)
      const same = await newNote(world, BASE);
      await save(world, same, BASE.replace("alpha", "ALPHA"));
      await save(world, same, BASE.replace("alpha", "ALPHA").replace("three", "THREE"));
      await save(world, same, BASE.replace("alpha", "ALPHA"), BASE);
      expect(await replayed(same)).toMatchObject({ outcome: "not_saved", writer_key: null });
    });
  }, 300_000);

  it("a conflict the writer won whole says `merged` in the edit log, and a later merge from the text is compared", async () => {
    await inWorld("shadow-jumped", async (world) => {
      const base = "alpha one\n\nbravo two";
      const id = await newNote(world, base);
      const first = base.replace("one", "FIRST");
      await save(world, id, first);
      await save(world, id, base.replace("one", "SECOND"), base); // the same line, from the older text: stored as sent
      expect((await q<{ lands: string }>(`SELECT e.lands FROM note_body_edits e JOIN note_versions v USING (note_id, version_key) JOIN blobs b ON b.hash = v.content_hash WHERE e.note_id = $1 AND b.content = $2`, [id, base.replace("one", "SECOND")])).rows[0]!.lands).toBe("merged");
      await save(world, id, first.replace("two", "TWO"), first);
      expect((await replayed(id)).outcome).toBe("computed");
    });
  }, 300_000);

  it("a resend of the same old text is not another not_saved", async () => {
    await inWorld("shadow-resend", async (world) => {
      const id = await merged(world, BASE, BASE.replace("alpha", "ALPHA"), BASE.replace("three", "THREE"));
      for (let i = 0; i < 3; i++) await save(world, id, BASE.replace("three", "THREE"), BASE);
      expect((await mergesOf(id)).filter((m) => m.outcome !== null)).toEqual([]);
      expect(await mergesOf(id)).toHaveLength(1);
    });
  }, 300_000);

  it("chain_broken, edit_unsound, error; a restart takes a waiting one up once more", async () => {
    await inWorld("shadow-broken", async (world) => {
      const make = () => merged(world, BASE, BASE.replace("alpha", "ALPHA"), BASE.replace("three", "THREE"));
      /** The writer's version: the one the merged save made. */
      const writerOf = async (id: string) => (await mergesOf(id))[0]!.writer_key!;

      const chain = await make();
      await q(`DELETE FROM note_body_edits WHERE version_key = $1 AND note_id = $2`, [await writerOf(chain), chain]);
      const unsound = await make();
      await q(`UPDATE note_body_edits SET ops = '[[9999,0,"z"]]'::jsonb WHERE version_key = $1 AND note_id = $2`, [await writerOf(unsound), unsound]);
      const broken = await make();
      await q(`UPDATE note_body_edits SET ops = '{}'::jsonb WHERE version_key = $1 AND note_id = $2`, [await writerOf(broken), broken]);
      await runBodyShadow();
      expect((await mergesOf(chain))[0]!.outcome).toBe("chain_broken");
      expect((await mergesOf(unsound))[0]!.outcome).toBe("edit_unsound");
      expect((await mergesOf(broken))[0]!.outcome).toBe("error");

      // the process went down while it was being worked on: run again once, then given up
      const again = await make();
      const never = await make();
      await q(`UPDATE body_shadow_merges SET attempts = 1 WHERE note_id = $1`, [again]);
      await q(`UPDATE body_shadow_merges SET attempts = 2 WHERE note_id = $1`, [never]);
      await runBodyShadow();
      expect((await mergesOf(again))[0]).toMatchObject({ outcome: "computed", attempts: 2 });
      expect((await mergesOf(never))[0]).toMatchObject({ outcome: "error", attempts: 3 });
    });
  }, 300_000);
});

describe.skipIf(!isTestDatabase())("the shadow mode never touches the save, counts once and forgets with the note", () => {
  it("a record that cannot be written leaves the save as it is", async () => {
    await inWorld("shadow-fails", async (world) => {
      await q(`ALTER TABLE body_shadow_merges ADD CONSTRAINT shadow_refused CHECK (false) NOT VALID`);
      const id = await merged(world, BASE, BASE.replace("alpha", "ALPHA"), BASE.replace("three", "THREE"));
      expect(await bodyOf(id)).toBe("ALPHA one\n\nbravo two\n\ncharlie THREE");
      expect((await q(`SELECT 1 FROM note_body_edits WHERE note_id = $1`, [id])).rows, "the edit log still has both, and the text the writer sent").toHaveLength(3);
      expect(await mergesOf(id)).toEqual([]);
    });
  }, 300_000);

  // PGlite has one connection, so no lock can be held against the save there: it checks the bound the function carries, a real Postgres also the lock
  it("a lock on the shadow's table neither fails the save nor holds it", async () => {
    await inWorld("shadow-locked", async (world) => {
      expect((await q(`SELECT proconfig FROM pg_proc WHERE proname = 'body_shadow_record_merge'`)).rows).toEqual([{ proconfig: ["lock_timeout=200ms"] }]);
      if (needsSecondConnection) return;
      const id = await newNote(world, BASE);
      await save(world, id, BASE.replace("alpha", "ALPHA"));
      const holder = await pool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("LOCK TABLE body_shadow_merges IN ACCESS EXCLUSIVE MODE");
        const started = Date.now();
        await save(world, id, BASE.replace("three", "THREE"), BASE);
        expect(Date.now() - started).toBeLessThan(5_000);
        expect(await bodyOf(id)).toBe("ALPHA one\n\nbravo two\n\ncharlie THREE");
      } finally {
        await holder.query("ROLLBACK");
        holder.release();
      }
      expect(await mergesOf(id)).toEqual([]);
    });
  }, 300_000);

  it("waiting merges have a ceiling, with or without a job: the oldest are dropped", async () => {
    await inWorld("shadow-ceiling", async (world) => {
      const id = await merged(world, BASE, BASE.replace("alpha", "ALPHA"), BASE.replace("three", "THREE"));
      await q(`ALTER TABLE body_shadow_merges ALTER COLUMN id RESTART WITH 1000000`);
      await noteSaveMerge(id, { writerKey: "a later save", baseHash: "x", headHash: "y", conflict: false });
      expect((await mergesOf(id)).map((m) => m.writer_key)).toEqual(["a later save"]);
    });
  }, 300_000);

  it("one row for one merge however often it runs; no text kept or reported; a note deleted for good takes its rows", async () => {
    await inWorld("shadow-once", async (world) => {
      const secret = "zebrasecret";
      const base = `${secret} one\n\nbravo two`;
      const id = await merged(world, base, base.replace("one", "ONE"), base.replace("two", "TWO"));
      const [row] = await mergesOf(id);
      await noteSaveMerge(id, { writerKey: row!.writer_key, baseHash: "x", headHash: "y", conflict: false });
      const first = await replayed(id);
      expect(await replayed(id)).toEqual(first);
      expect(await mergesOf(id)).toHaveLength(1);

      const dump = JSON.stringify([await mergesOf(id), (await q(`SELECT * FROM body_shadow_edit_checks WHERE note_id = $1`, [id])).rows]);
      expect(dump).not.toContain(secret);
      const report = await bodyShadowReport();
      expect(report).not.toContain(secret);
      expect(report).toContain("存檔合併 1 次");
      expect(report).toContain("甲乙相同 1 次");
      // a row of the character-by-character replay (its `source` says how the edits were made) answers another question: not counted with these
      await q(`INSERT INTO body_shadow_merges (note_id, writer_key, base_hash, head_hash, jia_conflict, outcome, same, source) VALUES ($1, 'old', 'x', 'y', false, 'computed', true, 'derived')`, [id]);
      const mixed = await bodyShadowReport();
      expect(mixed).toContain("存檔合併 1 次");
      expect(mixed).toContain("算的 1 次，不列入上面");
      await q(`DELETE FROM body_shadow_merges WHERE note_id = $1 AND writer_key = 'old'`, [id]);

      await world.call("DELETE", `/api/nodes/${id}`);
      await world.call("POST", `/api/nodes/${id}/purge`, { expected_ids: [id] });
      expect(await mergesOf(id)).toEqual([]);
      expect((await q(`SELECT 1 FROM body_shadow_edit_checks WHERE note_id = $1`, [id])).rows).toEqual([]);
      const cascades = await q<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid IN ('body_shadow_merges'::regclass, 'body_shadow_edit_checks'::regclass) AND contype = 'f' AND confdeltype = 'c'`);
      expect(cascades.rows[0]!.n, "every foreign key cascades (the merge's note; the check's workspace and edit)").toBe(3);
    });
  }, 300_000);
});

describe.skipIf(!isTestDatabase())("the edit log is checked row by row (batch 1)", () => {
  it("nothing wrong on saved data; a row made wrong on purpose is counted, as unfit or as another text", async () => {
    await inWorld("shadow-check", async (world) => {
      const id = await merged(world, BASE, BASE.replace("alpha", "ALPHA"), BASE.replace("three", "THREE"));
      await save(world, id, `${await bodyOf(id)}!`);
      const counts = async () => Object.fromEntries((await q<{ outcome: string; n: number }>(
        `SELECT outcome, count(*)::int AS n FROM body_shadow_edit_checks WHERE note_id = $1 GROUP BY outcome`, [id])).rows.map((r) => [r.outcome, r.n]));
      await runBodyShadow();
      expect(await counts()).toEqual({ ok: 3, not_exact: 1 }); // the other save, the text the writer sent, the save after

      for (const [ops, outcome] of [['[[9999,0,"z"]]', "unfit"], ['[[0,0,"z"]]', "mismatch"]] as const) {
        const other = await newNote(world, BASE);
        await save(world, other, `${BASE}.`);
        await q(`UPDATE note_body_edits SET ops = $1::jsonb WHERE note_id = $2`, [ops, other]);
        await runBodyShadow();
        expect((await q<{ outcome: string }>(`SELECT outcome FROM body_shadow_edit_checks WHERE note_id = $1`, [other])).rows).toEqual([{ outcome }]);
        expect(await bodyShadowReport()).toMatch(new RegExp(`${outcome} [^\\n]*：1`));
      }
    });
  }, 300_000);

  const checksOf = async (noteId: string) => (await q<{ outcome: string | null; attempts: number }>(
    `SELECT outcome, attempts FROM body_shadow_edit_checks WHERE note_id = $1 ORDER BY outcome NULLS FIRST`, [noteId])).rows;

  it("a pass is bounded by the size of the texts it reads, and takes at least one row", async () => {
    await inWorld("shadow-bound", async (world) => {
      await runBodyShadow();
      const long = "字".repeat(1_500_000); // 4.5 MB: over the pass's bound by itself
      const id = await newNote(world, long);
      await save(world, id, `${long}1`);
      await save(world, id, `${long}12`);
      await runBodyShadow();
      expect(await checksOf(id)).toHaveLength(1);
      await runBodyShadow();
      expect(await checksOf(id)).toEqual([{ outcome: "ok", attempts: 1 }, { outcome: "ok", attempts: 1 }]);
    });
  }, 300_000);

  it("a row that took the process down twice is given up, and counted before it is read", async () => {
    await inWorld("shadow-poison", async (world) => {
      const id = await newNote(world, BASE);
      await save(world, id, `${BASE}.`);
      await runBodyShadow();
      await q(`UPDATE body_shadow_edit_checks SET outcome = NULL WHERE note_id = $1`, [id]); // the process went down in the middle
      await runBodyShadow();
      expect(await checksOf(id)).toEqual([{ outcome: "ok", attempts: 2 }]);
      await q(`UPDATE body_shadow_edit_checks SET outcome = NULL WHERE note_id = $1`, [id]);
      await runBodyShadow();
      expect(await checksOf(id)).toEqual([{ outcome: "error", attempts: 3 }]);
    });
  }, 300_000);

  it("a failing edit check does not stop the merges' replay", async () => {
    await inWorld("shadow-steps", async (world) => {
      const id = await merged(world, BASE, BASE.replace("alpha", "ALPHA"), BASE.replace("three", "THREE"));
      await q(`ALTER TABLE body_shadow_edit_checks ADD CONSTRAINT shadow_refused CHECK (false) NOT VALID`);
      expect((await replayed(id)).outcome).toBe("computed");
    });
  }, 300_000);
});

describe("a row's work, counted before it runs", () => {
  const run = (attempts: number, error: unknown) => attempted(attempts, async () => { throw error; }, "given up", {});

  it("a passing database error is thrown on, so the row is tried again; any other ends it", async () => {
    for (const code of ["57014", "57P01", "08006", "ECONNRESET"]) {
      const passing = Object.assign(new Error("x"), { code });
      await expect(run(1, passing)).rejects.toBe(passing);
    }
    await expect(run(1, new Error("broken"))).resolves.toBe("given up");
    await expect(run(3, new Error("never run"))).resolves.toBe("given up");
  });
});
