// A repeating task's line on two nodes that exchange (helpers/distSim/realNode.ts). Each node moves its own line by the occurrences it has; the pointer
// written on one and the occurrences finished on the other can meet as a line on a finished occurrence whose next one exists. The scheduler's next pass
// (or the note's next save) on either moves it on, and the move travels like any other.
// SAFETY: databases made from the migrated template; nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { derivedIdName } from "@onden/markdown";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { derivedId } from "../services/derivedIds.js";
import { updateTask } from "../modules/tasks/update.js";
import { drainDueTasks } from "../modules/tasks/scheduler.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const after = (id: string) => derivedId(derivedIdName.taskSuccessor(id));
const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);
const line = (p: Peer, note: string) => on(p, async () => (await q<{ t: string }>(`SELECT task_id::text AS t FROM block_nodes WHERE note_id = $1`, [note])).rows[0]!.t);
const status = (p: Peer, id: string) => on(p, async () => (await q<{ v: string }>(`SELECT value AS v FROM node_attributes WHERE node_id = $1 AND key = '_task_status'`, [id])).rows[0]!.v);

describe.skipIf(!isTestDatabase())("a repeating task line on two nodes", () => {
  it("left on a finished occurrence by an exchange, it moves on at the next scheduler pass and both agree", async () => {
    const [a, b] = (await threePeers(open)) as unknown as [Peer, Peer];
    const made = await on(a, () => a.call("POST", "/api/nodes", { title: "Daily", markdown: "- [ ] run {task}\n", space_id: a.space })) as { id?: string; node?: { id: string } };
    const note = made.id ?? made.node!.id;
    const first = await line(a, note), second = after(first), third = after(second);
    await on(a, () => updateTask(a.owner, first, { recur: "1d", when_date: "2099-01-01" }));
    await on(a, () => updateTask(a.owner, first, { status: "done" }));
    await on(a, () => updateTask(a.owner, first, { status: "todo" }));
    await exchange(a, b);

    // B finishes the second (its line is on the first, so it stays); A, later, finishes the first (the third is not there yet: its line goes to the second)
    await on(b, () => updateTask(b.owner, second, { status: "done" }));
    await on(a, () => updateTask(a.owner, first, { status: "done" }));
    expect(await line(a, note)).toBe(second);
    await exchange(b, a);
    await exchange(a, b);
    for (const p of [a, b]) {
      expect(await line(p, note), `${p.name}: the exchange leaves the line behind`).toBe(second);
      expect(await status(p, second), p.name).toBe("done");
    }

    await on(a, () => drainDueTasks({ today: "2026-01-01" }));
    expect(await line(a, note)).toBe(third);
    await exchange(a, b);
    expect(await line(b, note)).toBe(third);
    expect(await status(b, third)).toBe("todo");
  }, 60_000);
});
