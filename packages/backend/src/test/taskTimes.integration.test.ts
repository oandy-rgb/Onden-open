// A task planned for several times (`_task_times`, @onden/markdown taskSpans) through the tasks route: what is stored,
// what the line in its note shows, and what the agenda, the repeat and the scheduler do with it.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { decodeTaskSpans, nextSpan, reminderMoments, taskSpans, shownTaskTimes, type PlannedSpan } from "@onden/markdown/task-spans";
import { apiOnError } from "../httpError.js";
import { q } from "../db.js";
import nodesRouter from "../routes/nodes.js";
import { mountModules } from "../modules/index.js";
import { tasksModule } from "../modules/tasks/index.js";
import { drainDueTasks } from "../modules/tasks/scheduler.js";
import { localDayId, spanNow } from "../localDay.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { taskRowById } from "../services/tasksStore.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { seedQ } from "./helpers/seedQ.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);

describe.skipIf(!isTestDb)("several times of one task (DB)", () => {
  const alice: ActorCtx = { id: "alice", name: "Alice", role: "admin", type: "human" };
  let actor: ActorCtx | null = null;
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
  app.route("/api/nodes", nodesRouter);
  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const row = async (id: string) => (await taskRowById(WS, id))!;
  const patch = async (id: string, body: Record<string, unknown>) => {
    const res = await send("PATCH", `/api/tasks/${id}`, body);
    expect(res.status, await res.clone().text()).toBe(200);
    return row(id);
  };
  const day = (offset: number) => {
    const d = new Date(`${localDayId()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const note = async (markdown: string): Promise<{ id: string; markdown: string }> => {
    const res = await send("POST", "/api/nodes", { title: `times ${randomUUID()}`, markdown });
    expect(res.status).toBe(201);
    return res.json() as Promise<{ id: string; markdown: string }>;
  };
  const bodyOf = async (id: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;
  const taskOfNote = async (noteId: string) => (await q<{ id: string }>(`SELECT task_id::text AS id FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL`, [noteId])).rows[0]!.id;
  const dates = (times: string | null) => decodeTaskSpans(times)!.map((s) => s.date);
  /** As a device that holds `held` and adds `span`. */
  const adding = (held: Awaited<ReturnType<typeof row>>, span: PlannedSpan) => {
    const from = taskSpans({ when: held.when_date, time: held.time, until: held.until, times: held.times });
    return { times: { from, to: [...from, span] } };
  };
  const create = async (body: Record<string, unknown>) => {
    const res = await send("POST", "/api/tasks", { id: randomUUID(), ...body });
    expect(res.status, await res.clone().text()).toBe(201);
    return row((await res.json() as { id: string }).id);
  };

  beforeAll(async () => {
    WS = String((await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('times', $1) RETURNING id`, [`times-${randomUUID()}`])).rows[0]!.id);
    Object.assign(alice, await persistActor(WS, alice));
    await setModulesOn(WS, ["tasks"]);
    mountModules(app, [tasksModule]);
    actor = alice;
  });

  it("a task with one time stores no list, as before", async () => {
    const task = await create({ title: "one", when_date: day(1), time: "10:00" });
    const saved = await patch(task.id, { when_date: day(2) });
    expect(saved).toMatchObject({ when_date: day(2), time: "10:00", times: null });
  });

  it("two devices that each add a time keep both, and the day and time spell the next one", async () => {
    const task = await create({ title: "two devices", when_date: day(2), time: "10:00", until: "11:00" });
    await patch(task.id, adding(task, { id: "a", date: day(5) }));
    const saved = await patch(task.id, adding(task, { id: "b", date: day(1), start: "14:00" })); // from the same old copy
    expect(dates(saved.times)).toEqual([day(1), day(2), day(5)]);
    expect(saved).toMatchObject({ when_date: day(1), time: "14:00", until: null });
  });

  it("the second time takes the time off the task's line and keeps it off; a time typed there changes the next one", async () => {
    const n = await note("- [ ] 15:00–16:00 talk {{task}}\n");
    const id = await taskOfNote(n.id);
    await patch(id, { when_date: day(1) });
    await patch(id, adding(await row(id), { id: "a", date: day(3), start: "09:00" }));
    expect(await bodyOf(n.id)).toMatch(/^- \[ \] talk \{\{task\}\}/);
    // editing the words writes nothing to the times
    let body = (await bodyOf(n.id)).replace("talk", "talk more");
    expect((await send("PATCH", `/api/nodes/${n.id}`, { markdown: body, base_markdown: await bodyOf(n.id) })).status).toBe(200);
    expect(await row(id)).toMatchObject({ title: "talk more", time: "15:00", until: "16:00" });
    expect(dates((await row(id)).times)).toEqual([day(1), day(3)]);
    body = (await bodyOf(n.id)).replace("talk more", "17:00 talk more");
    expect((await send("PATCH", `/api/nodes/${n.id}`, { markdown: body, base_markdown: await bodyOf(n.id) })).status).toBe(200);
    expect(decodeTaskSpans((await row(id)).times)!.map((s) => s.start)).toEqual(["17:00", "09:00"]);
    expect(await bodyOf(n.id)).toMatch(/^- \[ \] talk more \{\{task\}\}/); // taken in, it comes off the line
    // down to one: nothing is written back to the line
    const held = taskSpans({ when: null, time: null, until: null, times: (await row(id)).times });
    await patch(id, { times: { from: held, to: held.slice(1) } });
    expect(await bodyOf(n.id)).not.toMatch(/\d\d:\d\d/);
  });

  it("undoing the added time leaves the one it had, though the day stored had moved", async () => {
    const task = await create({ title: "undo", when_date: day(4), time: "10:00" });
    await patch(task.id, adding(task, { id: "a", date: day(1), start: "09:00" }));
    const added = (await q<{ id: string }>(
      `SELECT id::text AS id FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'ATTRIBUTE_SET' AND payload->>'key' = '_task_times' ORDER BY domain_events.id DESC LIMIT 1`,
      [WS, task.id])).rows[0]!.id;
    await restoreEvent(added, { actor: alice, workspaceId: WS, cascade: false });
    const back = await row(task.id);
    expect(shownTaskTimes({ when: back.when_date, time: back.time, until: back.until, times: back.times }, spanNow())).toMatchObject({ when: day(4), time: "10:00", more: 0 });
  });

  it("the agenda puts it by its next time, and with none left it is not overdue", async () => {
    const task = await create({ title: "passed", when_date: day(-3) });
    const saved = await patch(task.id, adding(task, { id: "a", date: day(-2) }));
    const bucket = async () => {
      const agenda = await (await send("GET", "/api/tasks/agenda")).json() as { buckets: Record<string, Array<{ id: string }>> };
      return Object.entries(agenda.buckets).find(([, rows]) => rows.some((r) => r.id === task.id))?.[0];
    };
    expect(await bucket()).toBe("unscheduled");
    await patch(task.id, adding(saved, { id: "b", date: day(1) }));
    expect(await bucket()).toBe("upcoming");
  });

  it("finishing a repeating one makes the next from the time it was planned with, alone", async () => {
    const task = await create({ title: "weekly", when_date: day(1), time: "10:00", recur: "1w" });
    await patch(task.id, adding(task, { id: "a", date: day(3), start: "20:00" }));
    await patch(task.id, { status: "done" });
    const next = (await q<{ id: string }>(`SELECT target_id AS id FROM domain_events WHERE workspace_id = $1 AND event_type = 'NODE_CREATED' AND payload->>'rolled_from' = $2`, [WS, task.id])).rows[0]!.id;
    expect(await row(next)).toMatchObject({ when_date: day(8), time: "10:00", times: null });
  });

  it("the scheduler does not call it missed while a time is still ahead", async () => {
    const task = await create({ title: "still ahead", when_date: day(-1), recur: "1w" });
    await patch(task.id, adding(task, { id: "a", date: day(2) }));
    // as it stands after a few days: the stored day is the time that has passed
    await seedQ(`UPDATE node_attributes SET value = $2 WHERE node_id = $1 AND key = '_task_when'`, [task.id, day(-1)]);
    await drainDueTasks();
    expect((await row(task.id)).status).toBe("todo");
  });

  it("with fifty times, one more is refused and the fifty stay: moved to today, or added on two devices", async () => {
    const task = await create({ title: "every day", when_date: day(-60) });
    const fifty = Array.from({ length: 50 }, (_, n) => ({ id: `p${n}`, date: day(n - 55) }));
    const full = await patch(task.id, { times: { from: taskSpans({ when: task.when_date, time: null, until: null }), to: fifty } });
    expect(decodeTaskSpans(full.times)).toHaveLength(50);
    const today = await send("PATCH", `/api/tasks/${task.id}`, { when_date: day(0) });
    expect(today.status).toBe(409);
    expect(await today.json()).toMatchObject({ error: "task_times_full" });
    expect(decodeTaskSpans((await row(task.id)).times)).toHaveLength(50);
    // forty-nine stored, two devices each add one from the same copy: the later one is told, not dropped
    const held = decodeTaskSpans((await patch(task.id, { times: { from: fifty, to: fifty.slice(1) } })).times)!;
    await patch(task.id, { times: { from: held, to: [...held, { id: "a", date: day(1) }] } });
    const later = await send("PATCH", `/api/tasks/${task.id}`, { times: { from: held, to: [...held, { id: "b", date: day(2) }] } });
    expect(later.status).toBe(409);
    expect(await later.json()).toMatchObject({ error: "task_times_full" });
    expect(decodeTaskSpans((await row(task.id)).times)!.map((s) => s.id)).toContain("a");
  });

  it("a repeating line planned twice keeps its next one's time when its words change after it is ticked", async () => {
    const n = await note("- [ ] 15:00–16:00 talk {{task}}\n");
    const id = await taskOfNote(n.id);
    await patch(id, { when_date: day(0), recur: "1w" });
    await patch(id, adding(await row(id), { id: "a", date: day(2), start: "09:00" }));
    let body = (await bodyOf(n.id)).replace("- [ ]", "- [x]");
    expect((await send("PATCH", `/api/nodes/${n.id}`, { markdown: body, base_markdown: await bodyOf(n.id) })).status).toBe(200);
    const next = (await q<{ id: string }>(`SELECT target_id AS id FROM domain_events WHERE workspace_id = $1 AND event_type = 'NODE_CREATED' AND payload->>'rolled_from' = $2`, [WS, id])).rows[0]!.id;
    expect(await row(next)).toMatchObject({ time: "15:00", until: "16:00" });
    body = (await bodyOf(n.id)).replace("talk", "talk more");
    expect((await send("PATCH", `/api/nodes/${n.id}`, { markdown: body, base_markdown: await bodyOf(n.id) })).status).toBe(200);
    expect(await row(next)).toMatchObject({ title: "talk more", time: "15:00", until: "16:00" });
  });

  it("a repeating line planned twice that the scheduler calls missed keeps the next one's time when its words change", async () => {
    const n = await note("- [ ] 15:00–16:00 missed talk {{task}}\n");
    const id = await taskOfNote(n.id);
    await patch(id, { when_date: day(-3), recur: "1w" });
    await patch(id, adding(await row(id), { id: "a", date: day(-2), start: "09:00" }));
    await drainDueTasks();
    const next = (await q<{ id: string }>(`SELECT target_id AS id FROM domain_events WHERE workspace_id = $1 AND event_type = 'NODE_CREATED' AND payload->>'rolled_from' = $2`, [WS, id])).rows[0]?.id
      ?? (await taskOfNote(n.id));
    expect(next).not.toBe(id);
    expect(await row(next)).toMatchObject({ time: "15:00", until: "16:00" });
    const body = (await bodyOf(n.id)).replace("missed talk", "missed talk more");
    expect((await send("PATCH", `/api/nodes/${n.id}`, { markdown: body, base_markdown: await bodyOf(n.id) })).status).toBe(200);
    expect(await row(next)).toMatchObject({ title: "missed talk more", time: "15:00", until: "16:00" });
  });

  /** A line planned twice: tomorrow at 15:00, and three days on at 09:00. */
  const plannedTwice = async (words: string, extra: Record<string, unknown> = {}, first = 1) => {
    const n = await note(`- [ ] 15:00–16:00 ${words} {{task}}\n`);
    const id = await taskOfNote(n.id);
    await patch(id, { when_date: day(first), ...extra });
    await patch(id, adding(await row(id), { id: "a", date: day(3), start: "09:00", end: "10:00" }));
    return { noteId: n.id, id, words };
  };
  const type = (noteId: string, words: string, time: string) => save(noteId, (body) => body.replace(words, `${time} ${words}`));
  const move = async (id: string, spanId: string, to: Partial<PlannedSpan>) => {
    const from = decodeTaskSpans((await row(id)).times)!;
    await patch(id, { times: { from, to: from.map((s) => (s.id === spanId ? { ...s, ...to } : s)) } });
  };
  const deleteAndPutBack = async (noteId: string) => {
    const line = await bodyOf(noteId);
    await save(noteId, () => "other words\n");
    await save(noteId, () => line);
  };
  const spansOf = async (id: string) => decodeTaskSpans((await row(id)).times)!;

  it("a time typed on the line and then moved stays moved when the line is deleted and put back", async () => {
    const { noteId, id, words } = await plannedTwice("typed-then-moved");
    await type(noteId, words, "17:00");
    await move(id, "first", { start: "18:00", end: "19:00" });
    await deleteAndPutBack(noteId);
    expect(await row(id)).toMatchObject({ time: "18:00", until: "19:00" });
  });

  it("a time typed on the line does not reach another time when its line is put back after that one has passed", async () => {
    const { noteId, id, words } = await plannedTwice("typed-then-passed");
    await type(noteId, words, "17:00");
    await move(id, "first", { date: day(-1) });
    await deleteAndPutBack(noteId);
    expect((await spansOf(id)).map((s) => [s.start, s.end])).toEqual([["17:00", undefined], ["09:00", "10:00"]]);
  });

  it.each([["in an earlier save", false], ["in the same save", true]])(
    "a time typed for the second of a repeating line, ticked %s, leaves the next one's time alone", async (_, together) => {
      const { noteId, id, words } = await plannedTwice(`typed-then-ticked-${together}`, { recur: "1w" }, -1);
      const typed = (body: string) => body.replace(words, `17:00 ${words}`);
      if (!together) await save(noteId, typed);
      await save(noteId, (body) => (together ? typed(body) : body).replace("- [ ]", "- [x]"));
      expect((await spansOf(id)).map((s) => s.start)).toEqual(["15:00", "17:00"]);
      const next = await taskOfNote(noteId);
      expect(next).not.toBe(id);
      expect(await bodyOf(noteId)).not.toMatch(/17:00/);
      await deleteAndPutBack(noteId);
      expect(await row(next)).toMatchObject({ time: "15:00", until: "16:00" });
    });

  it("a time typed that the next one already has comes off the line too", async () => {
    const { noteId, id, words } = await plannedTwice("same-time");
    await type(noteId, words, "15:00–16:00");
    expect(await bodyOf(noteId)).not.toMatch(/15:00/);
    await move(id, "first", { start: "18:00", end: "19:00" });
    await deleteAndPutBack(noteId);
    expect(await row(id)).toMatchObject({ time: "18:00", until: "19:00" });
  });

  it("times typed on two lines in one save both come off", async () => {
    const n = await note("- [ ] one {{task}}\n- [ ] two {{task}}\n");
    const ids = (await q<{ id: string }>(`SELECT task_id::text AS id FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL`, [n.id])).rows.map((r) => r.id);
    for (const id of ids) {
      await patch(id, { when_date: day(1) });
      await patch(id, adding(await row(id), { id: "a", date: day(3) }));
    }
    await save(n.id, (body) => body.replace("one", "17:00 one").replace("two", "18:00 two"));
    expect(await bodyOf(n.id)).not.toMatch(/\d\d:\d\d/);
    expect((await Promise.all(ids.map(async (id) => (await row(id)).time))).sort()).toEqual(["17:00", "18:00"]);
  });

  /** A repeating line planned twice and then ticked: its next occurrence has a time, the line shows none. */
  const nextOfTickedLine = async (words: string) => {
    const n = await note(`- [ ] 15:00–16:00 ${words} {{task}}\n`);
    const id = await taskOfNote(n.id);
    await patch(id, { when_date: day(0), recur: "1w" });
    await patch(id, adding(await row(id), { id: "a", date: day(2), start: "09:00" }));
    await save(n.id, (body) => body.replace("- [ ]", "- [x]"));
    const next = await taskOfNote(n.id);
    expect(next).not.toBe(id);
    const line = await bodyOf(n.id);
    expect(line).not.toMatch(/15:00/);
    return { noteId: n.id, next, line };
  };
  const save = async (noteId: string, edit: (body: string) => string) => {
    const base = await bodyOf(noteId);
    const res = await send("PATCH", `/api/nodes/${noteId}`, { markdown: edit(base), base_markdown: base });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  const KEPT = { time: "15:00", until: "16:00" };
  const untagged = (body: string) => body.replace(" {{task}}", "");

  it.each([
    ["the line deleted and put back", () => "other words\n", (line: string) => line],
    ["the tag taken off and put back", untagged, (line: string) => line],
    ["the line cut, and pasted lower one save later", () => "other words\n", (line: string) => `other words\n\n${line}`],
  ])("a repeating line planned twice keeps its next one's time: %s", async (what, away, back) => {
    const { noteId, next, line } = await nextOfTickedLine(what.split(" ").join("-"));
    await save(noteId, away);
    await save(noteId, () => back(line));
    expect(await taskOfNote(noteId)).toBe(next);
    expect(await row(next)).toMatchObject(KEPT);
  });

  it("a repeating line planned twice keeps its next one's time when deleting the line is undone", async () => {
    const { noteId, next, line } = await nextOfTickedLine("undone");
    await save(noteId, () => "other words\n");
    const deleted = (await q<{ id: string }>(
      `SELECT id::text AS id FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'NODE_UPDATED' ORDER BY domain_events.id DESC LIMIT 1`,
      [WS, noteId])).rows[0]!.id;
    await restoreEvent(deleted, { actor: alice, workspaceId: WS, cascade: false });
    expect(await bodyOf(noteId)).toBe(line);
    // the note's next save, whatever it changes
    await save(noteId, (body) => `${body}\nmore\n`);
    expect(await row(next)).toMatchObject(KEPT);
  });

  it("the next one of a repeat planned twice, no longer repeating, has its time on its line, and keeps it when its tag is taken off and put back", async () => {
    const { noteId, next } = await nextOfTickedLine("repeat-ended");
    await patch(next, { recur: null });
    const line = await bodyOf(noteId);
    expect(line).toMatch(/- \[ \] 15:00–16:00 /);
    await save(noteId, untagged);
    await save(noteId, () => line);
    expect(await row(next)).toMatchObject(KEPT);
  });

  it("the line of a missed occurrence's next one, deleted and put back, keeps its time", async () => {
    const n = await note("- [ ] 15:00–16:00 gone {{task}}\n");
    const id = await taskOfNote(n.id);
    await patch(id, { when_date: day(-3), recur: "1w" });
    await patch(id, adding(await row(id), { id: "a", date: day(-2), start: "09:00" }));
    await drainDueTasks();
    const next = await taskOfNote(n.id);
    expect(next).not.toBe(id);
    const line = await bodyOf(n.id);
    await save(n.id, () => "other words\n");
    await save(n.id, () => line);
    expect(await row(next)).toMatchObject(KEPT);
  });

  it("with its date cleared and nothing behind, it is a task with one time again, written on its line", async () => {
    const { noteId, id } = await plannedTwice("dateless");
    expect(await patch(id, { when_date: null })).toMatchObject({ when_date: null, time: "15:00", until: "16:00", times: null });
    expect(await bodyOf(noteId)).toContain("- [ ] 15:00–16:00 dateless");
    await deleteAndPutBack(noteId);
    expect(await row(id)).toMatchObject({ time: "15:00", until: "16:00" });
    await save(noteId, (body) => body.replace("15:00–16:00", "14:00–15:00"));
    expect(await bodyOf(noteId)).toContain("14:00–15:00 dateless");
    expect(await patch(id, { when_date: day(5) })).toMatchObject({ when_date: day(5), time: "14:00", until: "15:00", times: null });
  });

  const PAST: PlannedSpan[] = [{ id: "p", date: day(-3), start: "09:00" }, { id: "r", date: day(-2), start: "10:00", end: "11:00" }];
  it.each([
    ["two times behind, date cleared", PAST, true],
    ["two times behind", PAST, false],
    ["one time behind, date cleared", PAST.slice(0, 1), true],
    ["one time behind", PAST.slice(0, 1), false],
  ])("with %s, a time typed on the line waits for the next day and never touches what is behind", async (what, past, clear) => {
    const words = `behind-${what.replace(/\W+/g, "-")}`;
    const { noteId, id } = await plannedTwice(words);
    await patch(id, { times: { from: await spansOf(id), to: past } });
    if (clear) await patch(id, { when_date: null });
    await type(noteId, words, "14:00–15:00");
    expect(await bodyOf(noteId)).not.toMatch(/\d\d:\d\d/);
    expect(await row(id)).toMatchObject({ when_date: null, time: "14:00", until: "15:00" });
    await patch(id, { when_date: day(5) });
    const given = (await spansOf(id)).find((s) => s.date === day(5))!;
    expect(given).toMatchObject({ start: "14:00", end: "15:00" });
    expect(await bodyOf(noteId)).not.toMatch(/\d\d:\d\d/);
    await move(id, given.id, { start: "18:00", end: "19:00" });
    await deleteAndPutBack(noteId);
    expect(await row(id)).toMatchObject({ when_date: day(5), time: "18:00", until: "19:00" });
    expect((await spansOf(id)).filter((s) => s.date! < day(0))).toEqual(past);
  });

  it("a time typed that a time behind also has is still taken in before it comes off", async () => {
    const { noteId, id } = await plannedTwice("same-as-behind");
    await patch(id, { times: { from: await spansOf(id), to: PAST } });
    await patch(id, { time: "10:00", until: "11:00" }); // the stored fields now spell what a time behind spells
    await patch(id, { time: null });
    await type(noteId, "same-as-behind", "10:00–11:00");
    await patch(id, { when_date: day(5) });
    expect(await row(id)).toMatchObject({ when_date: day(5), time: "10:00", until: "11:00" });
  });

  it("clearing the day of a task with only a time behind leaves it with no day, not late, and that time as it was", async () => {
    const { id } = await plannedTwice("anytime-behind");
    await patch(id, { times: { from: await spansOf(id), to: PAST.slice(0, 1) } });
    const bucket = async () => {
      const agenda = await (await send("GET", "/api/tasks/agenda")).json() as { buckets: Record<string, Array<{ id: string }>> };
      return Object.entries(agenda.buckets).find(([, rows]) => rows.some((r) => r.id === id))?.[0];
    };
    // nothing but a day being cleared takes it off the day behind
    await patch(id, { evening: true });
    expect(await patch(id, { time: null })).toMatchObject({ when_date: day(-3) });
    expect(await spansOf(id)).toEqual([PAST[0]]);
    expect(await patch(id, { when_date: null })).toMatchObject({ when_date: null, time: null, until: null });
    expect(await spansOf(id)).toEqual([PAST[0], { id: "undated" }]);
    expect(await bucket()).toBe("unscheduled");
    await patch(id, { when_date: null });
    expect(await spansOf(id)).toEqual([PAST[0], { id: "undated" }]);
    await patch(id, { when_date: day(5) });
    expect(await spansOf(id)).toMatchObject([PAST[0]!, { date: day(5) }]);
    expect(await spansOf(id)).toHaveLength(2);
  });

  it("clearing the day of a task with times behind folds what is ahead into one time with no day", async () => {
    const { id } = await plannedTwice("folds");
    await patch(id, { times: { from: await spansOf(id), to: [PAST[0]!, ...await spansOf(id)] } });
    expect(await patch(id, { when_date: null })).toMatchObject({ when_date: null, time: "15:00", until: "16:00" });
    expect(await spansOf(id)).toEqual([PAST[0], { id: "undated", start: "15:00", end: "16:00" }]);
  });

  it.each([
    ["cut and pasted lower", () => "other words\n", (line: string) => `other words\n\n${line}`],
    ["left without its tag for one save", (body: string) => body.replace(" {{task}}", ""), (line: string) => line],
  ])("a line with a time, %s, comes back as new: the time on the line is the task's", async (what, away, back) => {
    const words = `put-back-${what.split(" ")[0]}`;
    const n = await note(`- [ ] 15:00–16:00 ${words} {{task}}\n`);
    const id = await taskOfNote(n.id);
    await patch(id, { when_date: day(1) });
    const line = await bodyOf(n.id);
    await save(n.id, away);
    // set on the calendar while the line was away
    await seedQ(`UPDATE node_attributes SET value = '18:00' WHERE node_id = $1 AND key = '_task_time'`, [id]);
    await seedQ(`UPDATE node_attributes SET value = '19:00' WHERE node_id = $1 AND key = '_task_until'`, [id]);
    await save(n.id, () => back(line));
    expect(await row(id)).toMatchObject({ time: "15:00", until: "16:00" });
  });

  it("a time changed while its line was left without its tag is the task's when the tag comes back", async () => {
    const n = await note("- [ ] 15:00 untagged-retimed {{task}}\n");
    const id = await taskOfNote(n.id);
    await patch(id, { when_date: day(1) });
    await save(n.id, (body) => body.replace(" {{task}}", ""));
    await save(n.id, (body) => body.replace("15:00", "16:00"));
    await save(n.id, (body) => body.replace("untagged-retimed", "untagged-retimed {{task}}"));
    expect(await row(id)).toMatchObject({ time: "16:00" });
  });

  it("a task planned once, its time taken off the line while the tag was off, has no time when the tag comes back", async () => {
    const n = await note("- [ ] 15:00 untagged-untimed {{task}}\n");
    const id = await taskOfNote(n.id);
    await patch(id, { when_date: day(1) });
    await save(n.id, (body) => body.replace(" {{task}}", ""));
    await save(n.id, (body) => body.replace("15:00 ", ""));
    await save(n.id, (body) => body.replace("untagged-untimed", "untagged-untimed {{task}}"));
    const back = await row(id);
    expect(back).toMatchObject({ when_date: day(1), time: null, until: null });
    expect(reminderMoments({ ...back, due_date: back.when_date })).toEqual([]);
  });

  // The line's text recorded while the tag was off has no tag; the time alone is over half of a short one.
  describe.each(["tel", "買牛奶"])("a short title, %s, whose tag was taken off and put back", (title) => {
    const TIMED = `- [ ] 15:00–16:00 ${title} {{task}}\n`;
    const taggedAgain = async (body: string) => {
      const n = await note(body);
      await save(n.id, untagged);
      await save(n.id, () => body);
      return { noteId: n.id, id: await taskOfNote(n.id) };
    };
    const stillThere = async (noteId: string, id: string, line: string) => {
      expect(await taskOfNote(noteId)).toBe(id);
      expect(await bodyOf(noteId)).toBe(line);
      return row(id);
    };

    it("stays the same task when a time is added", async () => {
      const { noteId, id } = await taggedAgain(TIMED);
      const held = await patch(id, { when_date: day(1) });
      await patch(id, adding(held, { id: "b", date: day(2), start: "19:00", end: "20:00" }));
      expect(dates((await stillThere(noteId, id, `- [ ] ${title} {{task}}\n`)).times)).toEqual([day(1), day(2)]);
    });

    it("stays the same task when its time is cleared, in the app or on the line", async () => {
      const inApp = await taggedAgain(TIMED);
      await patch(inApp.id, { time: null });
      expect(await stillThere(inApp.noteId, inApp.id, `- [ ] ${title} {{task}}\n`)).toMatchObject({ time: null });
      const onLine = await taggedAgain(TIMED);
      await save(onLine.noteId, (body) => body.replace("15:00–16:00 ", ""));
      expect(await stillThere(onLine.noteId, onLine.id, `- [ ] ${title} {{task}}\n`)).toMatchObject({ time: null });
    });

    it("stays the same task when it gets a time", async () => {
      const { noteId, id } = await taggedAgain(`- [ ] ${title} {{task}}\n`);
      await patch(id, { time: "15:00", until: "16:00" });
      expect(await stillThere(noteId, id, TIMED)).toMatchObject({ time: "15:00", until: "16:00" });
    });
  });

  it("a repeating task that had only a time repeats that one, not the time added to it", async () => {
    const n = await note("- [ ] 15:00–16:00 daily-untimed {{task}}\n");
    const id = await taskOfNote(n.id);
    await patch(id, { recur: "1d" });
    await patch(id, { times: { from: taskSpans({ when: null, time: "15:00", until: "16:00" }), to: [...taskSpans({ when: null, time: "15:00", until: "16:00" }), { id: "a", date: day(1), start: "09:00" }] } });
    await patch(id, { status: "done" });
    const next = await taskOfNote(n.id);
    expect(next).not.toBe(id);
    expect(await row(next)).toMatchObject({ when_date: day(2), time: "15:00", until: "16:00" });
  });

  it.each(["while its tag was off", "together with its tag"])("a time typed %s goes into the list and off the line, and never comes back over a later one", async (when) => {
    const words = `off-then-typed-${when.split(" ")[0]}`, off = `- [ ] ${words}\n`, on = `- [ ] 18:00 ${words} {{task}}\n`;
    const n = await note(`- [ ] 15:00–16:00 ${words} {{task}}\n`);
    const id = await taskOfNote(n.id);
    await patch(id, { when_date: day(1) });
    await patch(id, adding(await row(id), { id: "a", date: day(3), start: "09:00", end: "10:00" }));
    await save(n.id, () => off);
    if (when.startsWith("while")) await save(n.id, () => off.replace("[ ] ", "[ ] 18:00 "));
    await save(n.id, () => on);
    expect(await row(id)).toMatchObject({ time: "18:00" });
    expect(await bodyOf(n.id)).not.toMatch(/18:00/);
    // moved on the calendar, then the tag off and on with nothing else changed
    const spans = await spansOf(id);
    await patch(id, { times: { from: [spans[0]], to: [{ ...spans[0], start: "20:00", end: "21:00" }] } });
    await save(n.id, (body) => body.replace(" {{task}}", ""));
    await save(n.id, (body) => body.replace(words, `${words} {{task}}`));
    expect(await row(id)).toMatchObject({ time: "20:00", until: "21:00" });
  });

  it("a time with no day stays when a device that still holds the day adds another", async () => {
    const n = await note("- [ ] 15:00–16:00 anytime-then-added {{task}}\n");
    const id = await taskOfNote(n.id);
    await patch(id, { when_date: day(1) });
    const held = await row(id);
    await patch(id, { when_date: null });
    await patch(id, adding(held, { id: "a", date: day(3), start: "09:00", end: "10:00" }));
    expect(await spansOf(id)).toEqual([{ id: "a", date: day(3), start: "09:00", end: "10:00" }, { id: "undated", start: "15:00", end: "16:00" }]);
    expect(await bodyOf(n.id)).not.toMatch(/15:00/);
  });

  it("a time on a task never given a day stays when a day is added to it, and undoing the add leaves it", async () => {
    const n = await note("- [ ] 14:00–15:00 never-dated {{task}}\n");
    const id = await taskOfNote(n.id);
    await patch(id, { times: { from: [], to: [{ id: "a", date: day(3), start: "09:00" }] } });
    expect(await spansOf(id)).toEqual([{ id: "a", date: day(3), start: "09:00" }, { id: "undated", start: "14:00", end: "15:00" }]);
    const added = (await q<{ id: string }>(
      `SELECT id::text AS id FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'ATTRIBUTE_SET' AND payload->>'key' = '_task_times' ORDER BY domain_events.id DESC LIMIT 1`,
      [WS, id])).rows[0]!.id;
    await restoreEvent(added, { actor: alice, workspaceId: WS, cascade: false });
    const back = await row(id);
    expect(shownTaskTimes({ when: back.when_date, time: back.time, until: back.until, times: back.times }, spanNow())).toMatchObject({ when: null, time: "14:00", until: "15:00", more: 0 });
  });

  it.each([["still ahead", false], ["all behind", true]])(
    "a time typed in the save that ticks a repeating line, its times %s, is the ticked one's and not the next one's", async (what, behindAll) => {
      const words = `typed-and-ticked-${what.split(" ").join("-")}`;
      const { noteId, id } = await plannedTwice(words, { recur: "1w" });
      if (behindAll) await patch(id, { times: { from: await spansOf(id), to: [{ id: "first", date: day(-3), start: "15:00", end: "16:00" }, PAST[1]!] } });
      await save(noteId, (body) => body.replace(words, `17:00 ${words}`).replace("- [ ]", "- [x]"));
      const next = await taskOfNote(noteId);
      expect(next).not.toBe(id);
      expect(await row(next)).toMatchObject({ time: "15:00", until: "16:00" });
      expect((await spansOf(id)).map((s) => s.start)).toContain("17:00");
      expect(await bodyOf(noteId)).not.toMatch(/17:00/);
    });

  it("a time typed on the line of a task with fifty times behind is taken in: the note still saves", async () => {
    const { noteId, id } = await plannedTwice("fifty-behind");
    const fifty = Array.from({ length: 50 }, (_, n) => ({ id: `p${n}`, date: day(n - 55) }));
    await patch(id, { times: { from: await spansOf(id), to: fifty } });
    await type(noteId, "fifty-behind", "14:00");
    expect(await row(id)).toMatchObject({ when_date: null, time: "14:00" });
    expect(await spansOf(id)).toHaveLength(51);
    const full = await send("PATCH", `/api/tasks/${id}`, { when_date: day(5) }); // a fifty-first day is still too many
    expect(full.status).toBe(409);
    expect(await full.json()).toMatchObject({ error: "task_times_full" });
  });

  it("taking the line or its tag away, putting it back, editing its words, typing a time, moving it, giving it a day, clearing its date and letting days pass, in any order, keeps the next time and what is behind", async () => {
    let seed = (PROPS_SEED % 2147483646) + 1;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const realNow = Date.now();
    const listOf = async (id: string) => decodeTaskSpans((await row(id)).times);
    const nextOf = (spans: PlannedSpan[]) => nextSpan(spans, spanNow());
    const behind = (spans: PlannedSpan[] | null) => (spans ?? []).filter((s) => s.date !== undefined && s.date < day(0));
    // Short runs, each on its own note: the next of a ticked repeat (one time), or a line planned twice. No line is taken
    // away more than twice, nor whole after its tag alone was: in that order a note does not bring any task back, planned
    // twice or not, which is not what this is about.
    try {
      for (let round = 0; round < 8; round++) {
        vi.useFakeTimers({ toFake: ["Date"], now: realNow });
        const twice = round % 2 === 1;
        const name = `shuffled-${round}`;
        const made = twice ? await plannedTwice(name) : await nextOfTickedLine(name);
        const noteId = made.noteId;
        const task = "id" in made ? made.id : made.next;
        let want: { time: string | null; until: string | null } = { ...KEPT };
        let words = await bodyOf(noteId); // the line as it would be put back
        let there = true;
        let taken = 0;
        let untaggedOnce = false;
        let passed = 0;
        for (let step = 0; step < 10; step++) {
          const what = rand(8);
          const clock = `${String(11 + step).padStart(2, "0")}:30`;
          const listed = there ? await listOf(task) : null; // a task whose line is away is in the trash
          const kept = behind(listed);
          if (!there) { await save(noteId, () => words); there = true; }
          else if (what === 3) {
            // typed in front of the words, over whatever time the line has
            await save(noteId, (body) => body.replace(/(- \[.\] )(?:[\d:–]+ )?/, `$1${clock} `));
            want = { time: clock, until: null };
          } else if (what === 5) {
            expect(await patch(task, { when_date: null }), `round ${round} step ${step}`).toMatchObject({ when_date: null }); // no day, so not late
          } else if (what === 6) {
            await patch(task, { when_date: day(20 + step) });
          } else if (what === 7) {
            // every time with a day goes by
            const dated = listed !== null && nextOf(listed)?.date !== undefined;
            vi.setSystemTime(realNow + (++passed) * 60 * 86_400_000);
            if (dated) want = { time: null, until: null };
          } else if (what === 4) {
            const next = listed && nextOf(listed);
            if (listed && !next) continue; // nothing ahead to move
            want = { time: clock, until: "23:00" };
            if (next) await move(task, next.id, { start: clock, end: "23:00" });
            else await patch(task, want);
          } else if (what === 2 || taken === 2) {
            await save(noteId, (body) => body.replace("shuffled", "shuffled again"));
          } else {
            const whole: boolean = what === 0 && !untaggedOnce;
            untaggedOnce ||= !whole;
            words = await bodyOf(noteId);
            await save(noteId, whole ? () => "other words\n" : untagged);
            there = false;
            taken++;
            continue;
          }
          const at = `round ${round} step ${step} what ${what}`;
          const now = await listOf(task);
          if (now) {
            const next = nextOf(now);
            expect({ time: next?.start ?? null, until: next?.end ?? null }, at).toEqual(want);
            expect(await bodyOf(noteId), at).not.toMatch(/\d\d:\d\d/);
          } else expect(await row(task), at).toMatchObject(want);
          for (const span of kept) expect(now, at).toContainEqual(span);
        }
        vi.useRealTimers();
      }
    } finally {
      vi.useRealTimers();
    }
  }, 60_000);

  it("a device that holds all fifty times and sends one more is told the list is full", async () => {
    const task = await create({ title: "one more", when_date: day(-60) });
    const fifty = Array.from({ length: 50 }, (_, n) => ({ id: `p${n}`, date: day(n - 55) }));
    await patch(task.id, { times: { from: taskSpans({ when: task.when_date, time: null, until: null }), to: fifty } });
    const res = await send("PATCH", `/api/tasks/${task.id}`, { times: { from: fifty, to: [...fifty, { id: "a", date: day(1) }] } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "task_times_full" });
    expect(decodeTaskSpans((await row(task.id)).times)).toHaveLength(50);
  });

  it("refuses a list that breaks a rule, and a list sent beside a single day", async () => {
    const task = await create({ title: "bad", when_date: day(1) });
    for (const body of [
      { times: { from: [], to: [{ id: "a", date: "2027-02-30" }] } },
      { when_date: day(2), times: { from: [], to: [] } },
    ]) expect((await send("PATCH", `/api/tasks/${task.id}`, body)).status).toBe(400);
  });
});
