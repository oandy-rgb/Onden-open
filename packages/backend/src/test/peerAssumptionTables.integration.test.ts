// A6 of the own-node transport as the centre asks it (spine/carriedTables.ts; proposal own-node-transport-2026-11-22.md §2.11, §4.1): every table a snapshot carries
// is carried by bundles or declared derived, and every carried label has its stamp trigger in this database. The centre refuses to admit a device and to hand it
// a snapshot while it does not hold (peerPairing.integration.test.ts drives that through the routes). Both halves have a negative control.
import { describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { assertTablesCarried } from "../spine/carriedTables.js";
import { SNAPSHOT_SPECS } from "../spine/snapshotTables.js";
import { CARRIED_LABELS, UNIT_SOURCES } from "../spine/stampedMerge/dbUnits.js";
import { SYNC_CLASSES } from "../spine/syncClasses.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

type Refusal = { code?: string; message?: string; tables?: string[]; labels?: string[] };
const refusalOf = (p: Promise<void>) => p.then(() => null, (e: Refusal) => ({ code: e.code, message: String(e.message), tables: e.tables, labels: e.labels }));

/** Snapshot tables no bundle carries yet, each with why: A6 does not hold until this is empty, and the centre refuses a join until then. Only shrinks. */
// ratchet:list a6-not-carried-yet
const NOT_CARRIED_YET: Readonly<Record<string, string>> = {
  rss_seen: "its rows hang on an article each node fetches for itself (rss_staging, derived): a mark that arrives before its article is not made, and nothing makes it when the article comes",
};
const carriedTables = new Set(UNIT_SOURCES.map((s) => s.table));
const notCarriedToday = Object.keys(NOT_CARRIED_YET).sort();

describe("A6: the lists", () => {
  it("every table a snapshot carries is carried by bundles, declared derived, or named in NOT_CARRIED_YET with why (and nothing else); the derived ones say why", () => {
    expect(SNAPSHOT_SPECS.map((s) => s.table).filter((t) => !carriedTables.has(t) && SYNC_CLASSES[t]?.class !== "derived").sort()).toEqual(notCarriedToday);
    const derived = SNAPSHOT_SPECS.map((s) => s.table).filter((t) => SYNC_CLASSES[t]?.class === "derived");
    expect(derived).toEqual(["rss_staging"]);
    for (const t of derived) expect(SYNC_CLASSES[t]!.note.length, t).toBeGreaterThan(10);
  });
});

describe.skipIf(!isTestDatabase())("A6: what a snapshot carries, bundles carry or the table is derived", () => {
  it("refuses while a snapshot table is carried by no bundle, naming exactly those (today rss_seen: the first real join stays impossible until it travels)", async () => {
    const refused = await refusalOf(assertTablesCarried());
    if (notCarriedToday.length === 0) expect(refused).toBeNull();
    else {
      expect(refused).toMatchObject({ code: "peer_assumption_tables", tables: notCarriedToday, labels: [] });
      for (const t of notCarriedToday) expect(refused?.message).toContain(t);
    }
  });

  it("negative control of the code half: a table the lists do not account for is named; one bundles carry, or one declared derived, is not", async () => {
    const tables = [...SNAPSHOT_SPECS.map((s) => s.table), "a_new_table"];
    const carried = UNIT_SOURCES.map((s) => s.table);
    expect((await refusalOf(assertTablesCarried({ snapshotTables: tables, carried })))?.tables).toEqual([...notCarriedToday, "a_new_table"].sort());
    expect(await refusalOf(assertTablesCarried({ snapshotTables: tables, carried: [...carried, "a_new_table", ...notCarriedToday] }))).toBeNull();
    const derived = { ...SYNC_CLASSES, a_new_table: { class: "derived", note: "worked out on each node" } };
    expect((await refusalOf(assertTablesCarried({ snapshotTables: tables, carried, classOf: derived, labels: [] })))?.tables ?? []).toEqual(notCarriedToday);
  });

  it("every label a bundle carries has its stamp trigger here; negative control: a centre whose stamp trigger of a carried table is gone names that label", async () => {
    const all = await refusalOf(assertTablesCarried({ carried: [...carriedTables, ...notCarriedToday] }));
    expect(all).toBeNull();
    const seen = await withTransaction(async () => {
      await q(`DROP TRIGGER node_edges_sync_stamp_insert ON node_edges`);
      const refused = await refusalOf(assertTablesCarried({ carried: [...carriedTables, ...notCarriedToday] }));
      throw Object.assign(new Error("roll back"), { seen: refused });
    }).catch((e: { seen?: unknown }) => e.seen);
    expect(seen).toMatchObject({ code: "peer_assumption_tables", tables: [], labels: ["node_edges"], message: expect.stringContaining("node_edges (no stamp trigger here)") });
    expect(await refusalOf(assertTablesCarried({ carried: [...carriedTables, ...notCarriedToday] }))).toBeNull(); // rolled back: the trigger is there again
    expect(CARRIED_LABELS).toContain("node_edges");
  });
});
