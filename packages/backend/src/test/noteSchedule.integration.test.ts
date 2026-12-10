// A note's weekly time slots (`_schedule`, @onden/markdown noteSchedule.ts): the attribute write path every other
// attribute takes, merged slot by slot when the writer sends what it was made from (base_value), the same side as a
// drawing (services/attributeWrites.ts):
//   * two devices that each add a slot both keep theirs; without a base the later save overwrites (negative control);
//   * one device deletes every slot (an empty list, never a remove) while the other adds one: the added slot stays;
//   * one edits a slot, the other deletes it: the edit is kept and recorded as an ATTRIBUTE_CONFLICT;
//   * the same day skipped on one device and moved on the other: one conflict, and Revert gives back the other version;
//   * a value that breaks a rule is refused; the class-note mark is accepted only in its own shape.
//
// realPostgresAlso: the merge reads the stored value under a row lock inside the write transaction; only a real server
// has a second connection that could see it differently.
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import eventsRouter from "../routes/events.js";
import { SCHEDULE_ATTR, classNoteKey, decodeNoteSchedule, encodeNoteSchedule, type ScheduleSlot } from "@onden/markdown/note-schedule";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";

const database = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(database) || /_test\b/.test(database);
let workspaceId = "";
let actor: ActorCtx = { id: "schedule-admin", name: "Schedule", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/events", eventsRouter);
const send = (url: string, method: string, body: unknown = {}) => app.request(url, {
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

type ScheduleOverride = NonNullable<Parameters<typeof encodeNoteSchedule>[0]["overrides"]>[number];
const KEY = SCHEDULE_ATTR.schedule;
const TUE = "2026-12-08";
const slot = (id: string, over: Partial<ScheduleSlot> = {}): ScheduleSlot => ({ id, weekday: 2, start: "10:10", end: "12:00", ...over });
const enc = (slots: ScheduleSlot[], overrides?: ScheduleOverride[]) => encodeNoteSchedule({ slots, ...(overrides ? { overrides } : {}) });

async function newNote(extra: Record<string, unknown> = {}): Promise<Response> {
  return send("/nodes", "POST", { title: `course ${randomUUID().slice(0, 8)}`, markdown: "", ...extra });
}
async function newNoteId(): Promise<string> {
  const res = await newNote();
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
const put = (nodeId: string, value: string, base?: string) =>
  send(`/nodes/${nodeId}/attributes/${KEY}`, "PUT", { value, value_type: "text", is_inheritable: false, ...(base !== undefined ? { base_value: base } : {}) });
async function save(nodeId: string, value: string, base?: string): Promise<void> {
  const res = await put(nodeId, value, base);
  expect(res.status, await res.clone().text()).toBe(200);
}
const stored = async (nodeId: string) =>
  (await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = $2`, [nodeId, KEY])).rows[0]?.value;
const slotIds = async (nodeId: string) => decodeNoteSchedule(await stored(nodeId))!.slots.map((s) => s.id).sort();
const conflicts = async (nodeId: string) => (await q<{ id: string; payload: Record<string, unknown> }>(
  `SELECT id::text, payload FROM domain_events WHERE target_id = $1 AND event_type = 'ATTRIBUTE_CONFLICT' AND payload->>'key' = $2 ORDER BY domain_events.id`, [nodeId, KEY])).rows;

describe.skipIf(!isTestDb)("a note's weekly time slots (_schedule)", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('Schedule',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
  });

  it("two devices each add a slot from the same base: both stay, no conflict", async () => {
    const id = await newNoteId();
    const base = enc([slot("a")]);
    await save(id, base, "");
    await save(id, enc([slot("a"), slot("laptop", { weekday: 4 })]), base);
    await save(id, enc([slot("a"), slot("tablet", { weekday: 5 })]), base);
    expect(await slotIds(id)).toEqual(["a", "laptop", "tablet"]);
    expect(await conflicts(id)).toEqual([]);
  });

  it("one device deletes every slot while the other adds one: the added slot stays", async () => {
    const id = await newNoteId();
    const base = enc([slot("a")]);
    await save(id, base, "");
    await save(id, enc([slot("a"), slot("thu", { weekday: 4 })]), base);
    await save(id, enc([]), base);
    expect(await slotIds(id)).toEqual(["thu"]);
    expect(await conflicts(id)).toEqual([]);
  });

  it("negative control: the same saves without a base overwrite, and the laptop's slot is lost", async () => {
    const id = await newNoteId();
    await save(id, enc([slot("a")]));
    await save(id, enc([slot("a"), slot("laptop", { weekday: 4 })]));
    await save(id, enc([slot("a"), slot("tablet", { weekday: 5 })]));
    expect(await slotIds(id)).toEqual(["a", "tablet"]);
  });

  it("one device edits a slot, the other deletes it: the edit is kept and the conflict recorded", async () => {
    const id = await newNoteId();
    const base = enc([slot("a"), slot("b", { weekday: 4 })]);
    await save(id, base, "");
    await save(id, enc([slot("a", { start: "09:10" }), slot("b", { weekday: 4 })]), base); // laptop moves it earlier
    await save(id, enc([slot("b", { weekday: 4 })]), base); // tablet deletes it
    const now = decodeNoteSchedule(await stored(id))!;
    expect(now.slots.find((s) => s.id === "a")?.start).toBe("09:10");
    const recorded = await conflicts(id);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.payload.schedule_conflicts).toEqual([{ list: "slots", id: "a" }]);
  });

  it("the same day skipped on one device and moved on the other is one conflict; Revert gives the other version back", async () => {
    const id = await newNoteId();
    const base = enc([slot("a")]);
    await save(id, base, "");
    const skip: ScheduleOverride = { id: `a:${TUE}`, slotId: "a", date: TUE, kind: "skip" };
    const move: ScheduleOverride = { id: `a:${TUE}`, slotId: "a", date: TUE, kind: "move", toDate: "2026-12-09" };
    await save(id, enc([slot("a")], [skip]), base);
    await save(id, enc([slot("a")], [move]), base);
    expect(decodeNoteSchedule(await stored(id))!.overrides).toEqual([move]);
    const [conflict] = await conflicts(id);
    expect(conflict!.payload.schedule_conflicts).toEqual([{ list: "overrides", id: `a:${TUE}` }]);
    // A slot added meanwhile stays through the revert.
    const now = (await stored(id))!;
    await save(id, enc([...decodeNoteSchedule(now)!.slots, slot("later", { weekday: 3 })], [move]), now);
    const reverted = await send(`/events/${conflict!.id}/revert-conflict`, "POST");
    expect(reverted.status, await reverted.clone().text()).toBe(200);
    const after = decodeNoteSchedule(await stored(id))!;
    expect(after.overrides).toEqual([skip]);
    expect(after.slots.map((s) => s.id).sort()).toEqual(["a", "later"]);
  });

  it("refuses a value that breaks a rule, and keeps what was stored", async () => {
    const id = await newNoteId();
    await save(id, enc([slot("a")]), "");
    for (const bad of ["not json", enc([slot("a", { start: "12:00", end: "10:00" })]), enc([slot("a", { weekday: 9 as never })])]) {
      const res = await put(id, bad, enc([slot("a")]));
      expect(res.status, bad).toBe(400);
    }
    expect(await stored(id)).toBe(enc([slot("a")]));
  });

  it("the class-note mark: accepted in its own shape on a new note, refused otherwise", async () => {
    const course = await newNoteId();
    const ok = await newNote({ parent_id: course, attributes: [{ key: SCHEDULE_ATTR.classNote, value: classNoteKey(course, "a", TUE) }] });
    expect(ok.status, await ok.clone().text()).toBe(201);
    const made = ((await ok.json()) as { id: string }).id;
    const mark = (await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = $2`, [made, SCHEDULE_ATTR.classNote])).rows[0]?.value;
    expect(mark).toBe(classNoteKey(course, "a", TUE));
    const bad = await newNote({ parent_id: course, attributes: [{ key: SCHEDULE_ATTR.classNote, value: "12/8 課堂筆記" }] });
    expect(bad.status).toBe(400);
  });
});
