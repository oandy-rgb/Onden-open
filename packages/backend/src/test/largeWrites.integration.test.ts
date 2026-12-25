// Which writes plan each statement for the tables as they are (db.ts withBulkWrites, planThisTransactionForTablesAsTheyAre; issue #2001), told
// by the database itself (`SHOW plan_cache_mode` inside the write), not by cost: planning reads no rows, so a row count cannot tell an ordinary save
// that replans from one that does not. And two large writes at once: each analyzes the tables it fills (analyzeTablesOfLargeWrite), and ANALYZE
// holds its lock until the transaction ends, so the second must skip a table the first holds, not wait for it. A bundle read's refresh skips a held table too.
// Its own database (openNode), not the shared test database: the world's people and invitations are unique per database, and another file there
// builds the same world (placeIsOneWriteMigration: actors_pending_invite_email_uq, public CI run 45300444583).
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeTablesOfLargeWrite, q, withBulkWrites, withTransaction } from "../db.js";
import { createNote } from "../services/noteCreate.js";
import { refreshSenderStatistics } from "../spine/senderStatistics.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { needsSecondConnection } from "./helpers/pgliteSkips.js";
import { buildSourceWorld, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const planning = async () => (await q<{ plan_cache_mode: string }>(`SHOW plan_cache_mode`)).rows[0]!.plan_cache_mode;

/** A note made through createNote; `seen` gets plan_cache_mode as it is inside the note's own write. */
async function noteSeeing(world: SourceWorld, seen: string[]): Promise<void> {
  await createNote({ actor: world.owner, workspaceId: world.ws, id: randomUUID(), title: "Seen", markdown: "seen", spaceId: world.spaceA,
    event: { uiContext: "test.note" }, within: async () => { seen.push(await planning()); } });
}

describe.skipIf(!isTestDatabase())("which writes plan each statement for the tables as they are", () => {
  let world: SourceWorld;
  let node: RealNode;
  // opened in beforeAll, not while the file is collected: a skipped describe's body still runs, and openNode refuses without a *_test database
  beforeAll(async () => { node = await openNode("large-writes"); world = await buildSourceWorld(node); }, 300_000);
  afterAll(async () => { await node?.close().catch(() => undefined); });

  it("an ordinary save keeps the cached plans; a declared large write and a transaction past 100 versions plan each statement; the next transaction does not", async () => {
    await onNode(node, async () => {
      const ordinary: string[] = [], declared: string[] = [], pastHundred: string[] = [], after: string[] = [];
      await noteSeeing(world, ordinary);
      await withBulkWrites(() => noteSeeing(world, declared));
      await withTransaction(() => withEventTransaction(world.ws, async () => {
        for (let i = 0; i < 100; i++) await createNote({ actor: world.owner, workspaceId: world.ws, id: randomUUID(), title: `Many ${i}`, markdown: `many ${i}`, spaceId: world.spaceA, event: { uiContext: "test.import" } });
        pastHundred.push(await planning());
      }));
      await noteSeeing(world, after);
      expect({ ordinary, declared, pastHundred, after }).toEqual({ ordinary: ["auto"], declared: ["force_custom_plan"], pastHundred: ["force_custom_plan"], after: ["auto"] });
    });
  }, 300_000);

  it.skipIf(needsSecondConnection)("neither a second large write nor a read's statistics refresh waits for another transaction's ANALYZE lock: they skip the held tables", async () => {
    await onNode(node, async () => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let analyzed!: () => void;
      const firstHolds = new Promise<void>((resolve) => { analyzed = resolve; });
      const first = withTransaction(async () => { await analyzeTablesOfLargeWrite(); analyzed(); await held; });
      await firstHolds;
      const second = withTransaction(() => analyzeTablesOfLargeWrite()).then(() => "done" as const);
      const answer = await Promise.race([second, new Promise<"waited">((resolve) => setTimeout(() => resolve("waited"), 5_000))]);
      release();
      await first;
      await second;
      expect(answer).toBe("done");

      // The same for the read's own ANALYZE (spine/senderStatistics.ts): autovacuum holds this lock on a table while it analyzes it. A table of this test's
      // own, never analyzed, so it is stale whatever autovacuum has done to the others.
      await q(`CREATE TABLE held_statistics (id int)`);
      let unlock!: () => void;
      const stillLocked = new Promise<void>((resolve) => { unlock = resolve; });
      let locked!: () => void;
      const nowLocked = new Promise<void>((resolve) => { locked = resolve; });
      const holder = withTransaction(async () => { await q(`LOCK TABLE held_statistics IN SHARE UPDATE EXCLUSIVE MODE`); locked(); await stillLocked; });
      await nowLocked;
      const read = withTransaction(() => refreshSenderStatistics(["held_statistics"]));
      const reading = await Promise.race([read, new Promise<"waited">((resolve) => setTimeout(() => resolve("waited"), 5_000))]);
      unlock();
      await holder;
      await read;
      expect(reading).toEqual(["held_statistics"]);
    });
  }, 60_000);
});
