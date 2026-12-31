// Every stamp says how many stamps its write wrote (migration 260; permanent-delete redesign §2.8, §7 batch 3; owner's Q9 (a)). What this file proves, on a node of
// its own (a database from the migrated template):
//   - a local change counts at COMMIT: every stamp of its (origin, seq) carries the number of stamps that write left, across rows and tables; a later change has
//     its own count and leaves the earlier write's alone; a genesis stamp carries none;
//   - a unit a later write writes again takes the later write's count, not the earlier one's (sync_stamp_parts_unset), with the trigger dropped as the control;
//   - a transaction of many stamps reads the tables once at COMMIT (the first commit-time firing fills the write and notes it; the others read no table),
//     counted, with that note taken out as the control;
//   - a stamp of another write stored without a count takes the count its write's other stamps say, and is refused (OD260) when none says one;
//   - the conversion of a running server (the production shape of §4: permanent deletes and removals, never exchanged): the read-only preview in the migration's
//     header counts exactly the stamps and writes the migration fills, and after it every write's stamps carry its count;
//   - a node that holds any write of another node (it joined from a snapshot, took bundles, or holds an origin another node brought) is not converted: the
//     migration stops with its own code and changes nothing; an id this node had before a restore is its own, and is converted.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { allowUnstampedWrite, getWorkspaceId, q, withTransaction } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, makeCaller, openNode } from "./helpers/stampedWorld.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";
import { rerunMigration } from "./helpers/rerunMigration.js";
import { saveSticker } from "../services/stickers.js";
import { previewSqlOf } from "./helpers/versionsPreview.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

type Write = { origin: string; seq: string; stamps: number; parts: (number | null)[] };
/** Every write of the workspace: how many stamps (both tables) it has, and the counts they carry. */
async function writesOf(ws: string): Promise<Write[]> {
  return (await q<Write>(
    `SELECT origin, seq::text, count(*)::int AS stamps, array_agg(DISTINCT parts) AS parts FROM (
       SELECT origin, seq, parts FROM sync_stamps WHERE workspace_id = $1 UNION ALL SELECT origin, seq, parts FROM sync_stamp_heads WHERE workspace_id = $1) s
      GROUP BY 1, 2 ORDER BY 1, 2::bigint`, [ws])).rows;
}
const latest = async (ws: string): Promise<Write> => (await writesOf(ws)).filter((w) => w.origin !== "genesis").reduce((a, b) => (Number(b.seq) > Number(a.seq) ? b : a));
type Preview = { stamps: string; writes: string; foreign_stamps: string; stamps_size: string; heads_size: string };
const preview = async (): Promise<Preview> => (await q<Preview>(previewSqlOf("260_stamp_parts.sql"))).rows[0]!;

async function world() {
  const ws = await getWorkspaceId();
  const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
  const space = await makeSpace(ws, `Parts ${randomUUID().slice(0, 6)}`, [{ id: owner.id, permission: "edit" }]);
  return { ws, owner, space, call: makeCaller(owner) };
}

/** As before migration 260: no count anywhere. The commit-time fill is dropped first, or it would count them again; the migration run again puts it back. */
async function asBeforeTheMigration(): Promise<void> {
  await seedQ(`DROP TRIGGER sync_stamps_parts_fill ON sync_stamps; DROP TRIGGER sync_stamp_heads_parts_fill ON sync_stamp_heads;
               UPDATE sync_stamps SET parts = NULL WHERE parts IS NOT NULL; UPDATE sync_stamp_heads SET parts = NULL WHERE parts IS NOT NULL`);
}

describe.skipIf(!isTestDb)("the count of parts a stamp carries", () => {
  it("a local change: every stamp of its write carries the count the write left, a later change its own, genesis none", async () => {
    const node = await openNode("parts-local");
    open.push(node);
    await onNode(node, async () => {
      const { ws, space, call } = await world();
      const note = (await call("POST", "/api/nodes", { title: "Counted", markdown: "one", space_id: space })).id as string;
      const made = await latest(ws);
      expect(made.stamps, "the creation wrote at least its `*`").toBeGreaterThan(0);
      expect(made.parts, "one count, the number of stamps it left").toEqual([made.stamps]);
      await call("PATCH", `/api/nodes/${note}`, { title: "Counted again" });
      const renamed = await latest(ws);
      expect(Number(renamed.seq)).toBeGreaterThan(Number(made.seq));
      expect(renamed.parts).toEqual([renamed.stamps]);
      // the creation's stamps are as many as before, or fewer (the rename took the title's), and still say what the creation wrote
      const again = (await writesOf(ws)).find((w) => w.origin === made.origin && w.seq === made.seq);
      if (again) expect(again.parts, "the earlier write keeps its count").toEqual([made.stamps]);
      for (const w of await writesOf(ws)) {
        if (w.origin === "genesis") expect(w.parts, "genesis: none").toEqual([null]);
        else expect(w.parts.every((p) => p !== null && p >= 1), `${w.origin}:${w.seq}`).toBe(true);
      }
    });
  }, 300_000);

  // the stamp functions never name `parts`, so a unit a later write puts its stamp on would keep the earlier write's count without the
  // BEFORE trigger that empties it (and the commit-time fill fills only empty counts, so it would leave it)
  async function rewrittenUnit(call: ReturnType<typeof makeCaller>, ws: string, space: string) {
    const note = (await call("POST", "/api/nodes", { title: "Two units", markdown: "body one", space_id: space })).id as string;
    await call("PATCH", `/api/nodes/${note}`, { title: "Two units, again", markdown: "body two" });
    const first = await latest(ws);
    await call("PATCH", `/api/nodes/${note}`, { title: "Only the title" });
    const second = await latest(ws);
    const title = (await q<{ seq: string; parts: number | null }>(
      `SELECT seq::text, parts FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'title'`, [ws, note])).rows[0]!;
    return { first, second, title };
  }
  it("a unit a later write writes again carries the later write's count, not the earlier one's", async () => {
    const node = await openNode("parts-unset");
    open.push(node);
    await onNode(node, async () => {
      const { ws, space, call } = await world();
      const { first, second, title } = await rewrittenUnit(call, ws, space);
      expect(first.stamps, "the first change wrote the title and the body").toBeGreaterThanOrEqual(2);
      expect(second.stamps, "the second wrote fewer").toBeLessThan(first.stamps);
      expect(title.seq, "the title's stamp is the second write's").toBe(second.seq);
      expect(title.parts).toBe(second.stamps);
      expect(second.parts).toEqual([second.stamps]);
    });
  }, 300_000);
  it("the control: without sync_stamp_parts_unset the title's stamp keeps the earlier write's count", async () => {
    const node = await openNode("parts-unset-control");
    open.push(node);
    await onNode(node, async () => {
      const { ws, space, call } = await world();
      await seedQ(`DROP TRIGGER sync_stamps_parts_unset ON sync_stamps`);
      const { first, second, title } = await rewrittenUnit(call, ws, space);
      expect(title.seq).toBe(second.seq);
      expect(title.parts, "the count the first write left").toBe(first.stamps);
      expect(title.parts).not.toBe(second.stamps);
    });
  }, 300_000);

  // one deferred firing per stamp. Each asked the tables "is a stamp of this write still without a count?", with a plan the function
  // had cached while the tables were small (a read of the whole table), so the commit read the table once per stamp: N firings of N reads. Now the first firing
  // notes the write it filled in a setting of the transaction and the others compare with it. Counted, not timed (a bound in milliseconds is green
  // or red by the machine): the function is put back with a counter (a sequence, which a commit does not roll back) right after the comparison, so it counts the
  // firings that go on to read the tables. The control takes the comparison out.
  const BIG = 300;
  const REMEMBERED = "  IF current_setting('onden.stamp_parts_filled', true) = this_write THEN RETURN NULL; END IF;\n";
  async function countingFill(remembered: boolean): Promise<void> {
    const migration = readFileSync(join(import.meta.dirname, "../../db/migrations/260_stamp_parts.sql"), "utf8");
    const from = migration.indexOf("CREATE OR REPLACE FUNCTION sync_stamp_parts_fill()");
    // up to the end of the statement: its options (SET enable_seqscan = off) come after the language
    const end = migration.indexOf("$$ LANGUAGE plpgsql", from);
    const fill = migration.slice(from, migration.indexOf(";", end) + 1);
    expect(fill, "the whole function, with its options").toMatch(/\$\$ LANGUAGE plpgsql SET enable_seqscan = off;$/);
    expect(fill, "the comparison the control takes out").toContain(REMEMBERED);
    await seedQ(`CREATE SEQUENCE parts_fill_reads`);
    await seedQ(fill.replace(REMEMBERED, `${remembered ? REMEMBERED : ""}  PERFORM nextval('parts_fill_reads');\n`));
  }
  async function bigWrite(ws: string): Promise<{ reads: number; parts: number[] }> {
    const own = await allowUnstampedWrite("test: one transaction of many stamps", () => withTransaction(async () => {
      const s = (await q<{ s: { origin: string; seq: number } }>(`SELECT sync_stamp_current($1::uuid) AS s`, [ws])).rows[0]!.s;
      await q(`INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, deleted)
               SELECT $1::uuid, 'content_nodes', gen_random_uuid()::text, '*', $2, $3, 1, 0, true FROM generate_series(1, $4::int)`, [ws, s.origin, s.seq, BIG]);
      return s;
    }));
    const reads = Number((await q<{ n: string }>(`SELECT (CASE WHEN is_called THEN last_value ELSE 0 END)::text AS n FROM parts_fill_reads`)).rows[0]!.n);
    const parts = (await q<{ parts: number | null }>(`SELECT DISTINCT parts FROM sync_stamps WHERE workspace_id = $1 AND origin = $2 AND seq = $3`, [ws, own.origin, own.seq])).rows;
    return { reads, parts: parts.map((r) => r.parts!) };
  }
  it(`a transaction of ${BIG} stamps (a whole space deleted at once): every stamp gets the count at COMMIT, and the tables are read once`, async () => {
    const node = await openNode("parts-big");
    open.push(node);
    await onNode(node, async () => {
      const { ws } = await world();
      await countingFill(true);
      const { reads, parts } = await bigWrite(ws);
      expect(parts).toEqual([BIG]);
      expect(reads, `${BIG} firings, one write`).toBe(1);
    });
  }, 300_000);
  it("the control: without the write remembered, every firing reads the tables", async () => {
    const node = await openNode("parts-big-control");
    open.push(node);
    await onNode(node, async () => {
      const { ws } = await world();
      await countingFill(false);
      const { reads, parts } = await bigWrite(ws);
      expect(parts, "it counts the same").toEqual([BIG]);
      expect(reads).toBe(BIG);
    });
  }, 300_000);

  // the refusal of sync_stamp_parts_fill's other branch. A stamp of a write that is not this transaction's, stored without a count, takes
  // the count another stamp of that write says (a merge's copy of a creation's stamp); when none says one, this node does not count another write from its view.
  async function foreignWithoutCount(ws: string, other: string, said: number | null): Promise<unknown> {
    return allowUnstampedWrite("test: a stamp of another write stored without its count", () => withTransaction(async () => {
      await q(`SELECT sync_stamp_current($1::uuid)`, [ws]);
      const put = (parts: number | null) => q(`INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, deleted, parts)
        VALUES ($1::uuid, 'content_nodes', gen_random_uuid()::text, '*', $2, 7, 1, 0, true, $3)`, [ws, other, parts]);
      if (said !== null) await put(said);
      await put(null);
    })).then(() => null, (e: unknown) => e);
  }
  const countsOf = async (ws: string, other: string) => (await q<{ parts: number | null }>(
    `SELECT parts FROM sync_stamps WHERE workspace_id = $1 AND origin = $2 ORDER BY parts NULLS LAST`, [ws, other])).rows.map((r) => r.parts);
  it("a stamp of another write stored without its count, and no stamp of that write saying one: OD260 at COMMIT, nothing stored; with one saying 3, it takes 3", async () => {
    const node = await openNode("parts-raise");
    open.push(node);
    await onNode(node, async () => {
      const { ws } = await world();
      const lone = randomUUID();
      const e = (await foreignWithoutCount(ws, lone, null)) as { code?: string; message?: string } | null;
      expect(e?.code).toBe("OD260");
      expect(e?.message).toContain("stored without its count of parts");
      expect(await countsOf(ws, lone), "rolled back").toEqual([]);
      const said = randomUUID();
      expect(await foreignWithoutCount(ws, said, 3)).toBeNull();
      expect(await countsOf(ws, said), "the count its other stamp says").toEqual([3, 3]);
    });
  }, 300_000);

  it("the deferred checks run early (SET CONSTRAINTS ALL IMMEDIATE) and the transaction writes more: every stamp ends with the count of all of them", async () => {
    const node = await openNode("parts-immediate");
    open.push(node);
    await onNode(node, async () => {
      const { ws } = await world();
      const write = (n: number, s: { origin: string; seq: number }) => q(`INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, deleted)
        SELECT $1::uuid, 'content_nodes', gen_random_uuid()::text, '*', $2, $3, 1, 0, true FROM generate_series(1, $4::int)`, [ws, s.origin, s.seq, n]);
      const own = await allowUnstampedWrite("test: a fill run early", () => withTransaction(async () => {
        const s = (await q<{ s: { origin: string; seq: number } }>(`SELECT sync_stamp_current($1::uuid) AS s`, [ws])).rows[0]!.s;
        await write(3, s);
        await q(`SET CONSTRAINTS ALL IMMEDIATE`);
        expect((await q<{ parts: number }>(`SELECT DISTINCT parts FROM sync_stamps WHERE workspace_id = $1 AND origin = $2 AND seq = $3`, [ws, s.origin, s.seq])).rows).toEqual([{ parts: 3 }]);
        await q(`SET CONSTRAINTS ALL DEFERRED`);
        await write(2, s);
        return s;
      }));
      expect((await q<{ parts: number }>(`SELECT DISTINCT parts FROM sync_stamps WHERE workspace_id = $1 AND origin = $2 AND seq = $3`, [ws, own.origin, own.seq])).rows).toEqual([{ parts: 5 }]);
    });
  }, 300_000);

  it("the conversion of a server of the production shape: the preview counts what the migration fills, and every write then carries its count", async () => {
    const node = await openNode("parts-convert");
    open.push(node);
    await onNode(node, async () => {
      const { ws, space, call } = await world();
      // the kinds §4 found on the production server: a note deleted for good, attributes and tags removed, and the live rows around them
      const keep = (await call("POST", "/api/nodes", { title: "Kept", markdown: "a", space_id: space })).id as string;
      const gone = (await call("POST", "/api/nodes", { title: "Gone for good", markdown: "b", space_id: space })).id as string;
      const tag = (await call("POST", "/api/tags", { name: `parts-${randomUUID().slice(0, 6)}` })).id as string;
      for (const n of [keep, gone]) await call("PUT", `/api/nodes/${n}/tags/${tag}`, {});
      await call("PUT", `/api/nodes/${keep}/attributes/parts_a`, { value: "one" });
      await call("PUT", `/api/nodes/${keep}/attributes/parts_b`, { value: "two" });
      await call("DELETE", `/api/nodes/${keep}/attributes/parts_a`);
      await call("DELETE", `/api/nodes/${keep}/tags/${tag}`);
      await call("DELETE", `/api/nodes/${gone}`);
      await call("POST", `/api/nodes/${gone}/purge`, { expected_ids: [gone] });
      const tombstones = Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM sync_stamps WHERE workspace_id = $1 AND field = '*' AND deleted`, [ws])).rows[0]!.n);
      expect(tombstones, "deletes and removals are in the database").toBeGreaterThanOrEqual(3);
      await asBeforeTheMigration();
      const seen = await preview();
      await rerunMigration("260_stamp_parts");
      const filled = (await q<{ stamps: string; writes: string }>(
        `SELECT count(*)::text AS stamps, count(DISTINCT (workspace_id, origin, seq))::text AS writes FROM (
           SELECT workspace_id, origin, seq FROM sync_stamps WHERE parts IS NOT NULL UNION ALL SELECT workspace_id, origin, seq FROM sync_stamp_heads WHERE parts IS NOT NULL) s`)).rows[0]!;
      expect(Number(seen.foreign_stamps), "never exchanged").toBe(0);
      expect(Number(seen.stamps), "something was counted").toBeGreaterThan(0);
      expect(seen.stamps_size, "the size of each table, for the time a deploy takes").toMatch(/\d/);
      expect(seen.heads_size).toMatch(/\d/);
      expect({ stamps: filled.stamps, writes: filled.writes }).toEqual({ stamps: seen.stamps, writes: seen.writes });
      for (const w of await writesOf(ws)) {
        if (w.origin === "genesis") expect(w.parts).toEqual([null]);
        else expect(w.parts, `${w.origin}:${w.seq}`).toEqual([w.stamps]);
      }
      // and the commit-time count is back: a change after the migration is counted
      await call("PATCH", `/api/nodes/${keep}`, { title: "After the migration" });
      const after = await latest(ws);
      expect(after.parts).toEqual([after.stamps]);
    });
  }, 300_000);

  // J joined from P's snapshot and took no bundle since (no 'admitted' row); P overwrote a unit of a write W after the cut. Each would count
  // W from its own view, P 1 and J 2, and the merge refuses one write with two contents for good. So any stamp of another node stops the migration.
  const FOREIGN: Array<{ name: string; vouched: "snapshot" | "admitted" | "brought" | null }> = [
    { name: "joined from another node's snapshot (vouched 'snapshot', no bundle since)", vouched: "snapshot" },
    { name: "took bundles from another node (vouched 'admitted')", vouched: "admitted" },
    { name: "holds an origin another node brought (vouched by that node)", vouched: "brought" },
    { name: "holds stamps of an origin it has no row for", vouched: null },
  ];
  for (const c of FOREIGN) {
    it(`a node that ${c.name} is not converted: the preview counts the stamps, the migration stops with OD260 and changes nothing`, async () => {
      const node = await openNode("parts-foreign");
      open.push(node);
      await onNode(node, async () => {
        const { ws, space, call } = await world();
        await call("POST", "/api/nodes", { title: "Here", markdown: "a", space_id: space });
        const made = await latest(ws);
        const other = randomUUID();
        if (c.vouched) await seedQ(`INSERT INTO sync_origins (workspace_id, origin, vouched_by) VALUES ($1, $2, $3)`, [ws, other, c.vouched === "brought" ? randomUUID() : c.vouched]);
        await asBeforeTheMigration();
        // the creation is the other node's write, taken here
        await seedQ(`UPDATE sync_stamps SET origin = $2 WHERE workspace_id = $1 AND origin = $3 AND seq = $4`, [ws, other, made.origin, made.seq]);
        await seedQ(`UPDATE sync_stamp_heads SET origin = $2 WHERE workspace_id = $1 AND origin = $3 AND seq = $4`, [ws, other, made.origin, made.seq]);
        expect(Number((await preview()).foreign_stamps), "the preview says the migration will stop").toBe(made.stamps);
        const before = await writesOf(ws);
        const e = await rerunMigration("260_stamp_parts").then(() => null, (err: { code?: string }) => err);
        expect(e?.code).toBe("OD260");
        expect(await writesOf(ws)).toEqual(before);
      });
    }, 300_000);
  }

  it("an id this node had before a restore (vouched 'self-restore') is its own: converted, its write with its count", async () => {
    const node = await openNode("parts-self-restore");
    open.push(node);
    await onNode(node, async () => {
      const { ws, space, call } = await world();
      await call("POST", "/api/nodes", { title: "Before the restore", markdown: "a", space_id: space });
      const made = await latest(ws);
      const former = randomUUID();
      await seedQ(`INSERT INTO sync_origins (workspace_id, origin, vouched_by) VALUES ($1, $2, 'self-restore')`, [ws, former]);
      await asBeforeTheMigration();
      await seedQ(`UPDATE sync_stamps SET origin = $2 WHERE workspace_id = $1 AND origin = $3 AND seq = $4`, [ws, former, made.origin, made.seq]);
      await seedQ(`UPDATE sync_stamp_heads SET origin = $2 WHERE workspace_id = $1 AND origin = $3 AND seq = $4`, [ws, former, made.origin, made.seq]);
      expect(Number((await preview()).foreign_stamps)).toBe(0);
      await rerunMigration("260_stamp_parts");
      const w = (await writesOf(ws)).find((x) => x.origin === former && x.seq === made.seq);
      expect(w, "the former id's write is still there").toBeTruthy();
      expect(w!.parts).toEqual([made.stamps]);
    });
  }, 300_000);

  // stickers (migration 259) came after this count was written: its rows are stamped like any other table's, so both the commit-time fill and the conversion,
  // which read sync_stamps and sync_stamp_heads without naming a table, count them too
  it("a sticker's write counts like any other table's, at COMMIT and in the conversion", async () => {
    const node = await openNode("parts-sticker");
    open.push(node);
    await onNode(node, async () => {
      const { ws, owner } = await world();
      const sticker = randomUUID();
      await saveSticker(owner, { id: sticker, name: "貓", set_name: "動物",
        content: { box: { w: 20, h: 10 }, ink: { strokes: [{ id: "s1", points: [[0, 0], [20, 10]], color: "#15130d", size: 4, toolId: "pen" }], shapes: [] }, texts: [], images: [] } });
      const stickerStamps = async () => (await q<{ origin: string; seq: string }>(
        `SELECT DISTINCT origin, seq::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'stickers' AND row_key = $2`, [ws, sticker])).rows;
      const [made] = await stickerStamps();
      expect(made, "the sticker's save left stamps").toBeTruthy();
      const atCommit = (await writesOf(ws)).find((w) => w.origin === made!.origin && w.seq === made!.seq)!;
      expect(atCommit.parts, "at COMMIT").toEqual([atCommit.stamps]);
      await asBeforeTheMigration();
      await rerunMigration("260_stamp_parts");
      const converted = (await writesOf(ws)).find((w) => w.origin === made!.origin && w.seq === made!.seq)!;
      expect(converted.parts, "after the conversion").toEqual([atCommit.stamps]);
    });
  }, 300_000);

  // the snapshot's way in: one page of a snapshot is checked against itself (partsProblem), and every page against what the pages
  // before it stored (storedPartsClash), so a write whose stamps are on two pages cannot say two counts
  it("a snapshot whose later page says another count for a write an earlier page stored: join_stamp_conflict; the same snapshot untouched joins (the control)", async () => {
    const src = await openNode("parts-snapshot-src");
    open.push(src);
    const world = await buildSourceWorld(src);
    // Which rows share a page follows from their random ids: where no write's stamps were cut apart, smaller pages cut one.
    type Split = { origin: string; seq: number; page: number };
    const firstSplit = (pages: Awaited<ReturnType<typeof capture>>["pages"]): Split | null => {
      const pageOf = new Map<string, number>();
      for (const [at, page] of pages.entries()) {
        for (const i of page.items) for (const st of i.kind === "row" ? i.stamps : i.kind === "life" ? [i.stamp] : []) for (const w of [st, ...st.heads]) {
          if (w.origin === "genesis") continue;
          const key = `${w.origin}:${w.seq}`;
          const first = pageOf.get(key);
          if (first === undefined) pageOf.set(key, at);
          else if (first < at) return { origin: w.origin, seq: w.seq, page: at };
        }
      }
      return null;
    };
    let cap = await capture(src, world, 12_000);
    let split = firstSplit(cap.pages);
    for (const bytes of [6_000, 3_000, 1_500]) {
      if (split) break;
      cap = await capture(src, world, bytes);
      split = firstSplit(cap.pages);
    }
    expect(split, "a write of the source world has stamps on two pages").toBeTruthy();
    const { origin, seq, page } = split!;
    const spoilt: typeof cap = structuredClone(cap);
    spoilt.pages.slice(page).forEach((p) => { for (const i of p.items) for (const st of i.kind === "row" ? i.stamps : i.kind === "life" ? [i.stamp] : []) for (const w of [st, ...st.heads]) {
      if (w.origin === origin && w.seq === seq) w.parts = (w.parts ?? 0) + 1;
    } });
    const dst = await openNode("parts-snapshot-dst");
    open.push(dst);
    const e = await fillFrom(dst, world, spoilt).then(() => null, (err: { code?: string; message?: string }) => err);
    expect(e?.code).toBe("join_stamp_conflict");
    expect(e?.message).toContain("this node holds it as");
    const control = await openNode("parts-snapshot-control");
    open.push(control);
    await fillFrom(control, world, cap);
  }, 600_000);
});
