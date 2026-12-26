// A missed repeating task: the day that rolls it still has its own occurrence, and one with a deadline waits until
// the deadline has passed.
// SAFETY: only runs against a *_test database; skips otherwise.
import { beforeAll, describe, expect, it } from "vitest";
import { q, getWorkspaceId } from "../db.js";
import { createTask } from "../modules/tasks/create.js";
import { drainDueTasks } from "../modules/tasks/scheduler.js";
import { derivedIdName } from "@onden/markdown";
import { derivedId } from "../services/derivedIds.js";
import { taskRowById } from "../services/tasksStore.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { turnModuleOn } from "./helpers/setModulesOn.js";

let owner: ActorCtx = { id: "rm-owner", name: "Owner", role: "admin", type: "human" };
const successor = (id: string) => derivedId(derivedIdName.taskSuccessor(id));

describe.skipIf(!isTestDatabase())("a missed repeating task", () => {
  let WS = "";
  beforeAll(async () => {
    WS = await getWorkspaceId();
    owner = await persistActor(WS, owner);
    await turnModuleOn(WS, "tasks");
  });
  const make = async (fields: { when_date: string; recur: string; deadline?: string }) =>
    (await createTask(owner, { title: "water", ...fields })).id;
  const row = async (id: string) => (await taskRowById(WS, id))!;

  it("gives today its own occurrence, and keeps the missed one on record", async () => {
    const first = await make({ when_date: "2026-12-28", recur: "1d" });
    await drainDueTasks({ today: "2026-12-29" });
    expect((await row(first)).status).toBe("cancelled");
    expect(await row(successor(first))).toMatchObject({ status: "todo", when_date: "2026-12-29" });
    const missed = await q(`SELECT payload->>'when_date' AS day FROM domain_events WHERE event_type = 'TASK_OCCURRENCE_MISSED' AND target_id = $1`, [first]);
    expect(missed.rows).toEqual([{ day: "2026-12-28" }]);
    await drainDueTasks({ today: "2026-12-29" });
    expect((await row(successor(first))).status).toBe("todo");
  });

  it("lands on today after several days away", async () => {
    const first = await make({ when_date: "2026-12-20", recur: "1d" });
    await drainDueTasks({ today: "2026-12-29" });
    expect((await row(successor(first))).when_date).toBe("2026-12-29");
  });

  it("waits for the deadline to pass", async () => {
    const first = await make({ when_date: "2026-12-21", deadline: "2026-12-23", recur: "1w" });
    await drainDueTasks({ today: "2026-12-22" });
    await drainDueTasks({ today: "2026-12-23" });
    expect((await row(first)).status).toBe("todo");
    await drainDueTasks({ today: "2026-12-24" });
    expect((await row(first)).status).toBe("cancelled");
    expect(await row(successor(first))).toMatchObject({ when_date: "2026-12-28", deadline: "2026-12-30" });
  });
});
