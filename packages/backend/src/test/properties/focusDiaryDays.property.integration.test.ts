// Which day a focus record and its diary line belong to (modules/tasks/focus.ts focusOfDay and endFocus with 寫進日記,
// services/dayNotes.ts), over random days of use: the clock crosses midnight, clock changes, a leap day and a year end,
// the workspace's zone and the hour its day starts at change in between.
//
//  J1  every record is listed on exactly one day: the day it BEGAN on the workspace's clock as it stands now (none lost
//      between two days, none listed twice);
//  J2  every sentence sent to the diary is written exactly once, in the note of the day the record began on the clock
//      of that moment — also when it ended past midnight;
//  J3  a day has one note: however many sentences, zone changes and late nights, no second note of the same date.
//
// The reference day is computed here from Intl (the wall date, the day before while the wall clock is before the start
// hour). Records are not on a task. Run count: PROPS_RUNS (default 8), seed PROPS_SEED.
// SAFETY: skips unless DATABASE_URL points at a *_test database.
// Replay: PROPS_SEED=<seed> PROPS_RUNS=<n> npx vitest run src/test/properties/focusDiaryDays

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import fc from "fast-check";

let WS = "";
vi.mock("../../db.js", async (original) => ({ ...await original<typeof import("../../db.js")>(), getWorkspaceId: async () => WS }));

import { apiOnError } from "../../httpError.js";
import { pool, q } from "../../db.js";
import { resetDayClock, setDayClock } from "../../localDay.js";
import tasksRouter from "../../modules/tasks/routes.js";
import { awaitAllDispatchers } from "../../services/dispatcherQueue.js";
import type { ActorCtx } from "../../types.js";
import { persistActor } from "../helpers/persistActor.js";
import { registerShippedModules } from "../helpers/registerShippedModules.js";
import { setModulesOn } from "../helpers/setModulesOn.js";
import { isTestDatabase } from "../helpers/testDatabase.js";
import { checkAsync } from "../helpers/propsConfig.js";

const RUN_CAP = process.env.PROPS_RUNS ? 1000 : 8; // the daily long run stays inside the file's time limit
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ZONES = ["UTC", "Asia/Taipei", "America/New_York", "Europe/Berlin", "Pacific/Pago_Pago", "Pacific/Kiritimati", "Australia/Lord_Howe"];
const BASES = ["2026-03-07", "2026-03-28", "2026-10-24", "2026-10-31", "2028-02-28", "2026-12-31", "2026-06-10"];

type Clock = { zone: string; dayStart: number };
const formats = new Map<string, Intl.DateTimeFormat>();
/** The workspace day of the instant `at`. */
function dayOf(at: number, c: Clock): string {
  let f = formats.get(c.zone);
  if (!f) formats.set(c.zone, f = new Intl.DateTimeFormat("en-CA", { timeZone: c.zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit" }));
  const p = Object.fromEntries(f.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  const wallDay = `${p.year}-${p.month}-${p.day}`;
  return Number(p.hour) < c.dayStart ? addDay(wallDay, -1) : wallDay;
}
const addDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

type Op =
  | { k: "wait"; ms: number }
  | { k: "focus"; ms: number; diary: boolean }
  | { k: "zone"; zone: string }
  | { k: "dayStart"; hour: number };
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ k: fc.constant("wait" as const), ms: fc.constantFrom(MIN, HOUR, 3 * HOUR, 11 * HOUR, 23 * HOUR, 49 * HOUR) }) },
  { weight: 5, arbitrary: fc.record({ k: fc.constant("focus" as const), ms: fc.constantFrom(MIN, 25 * MIN, 2 * HOUR, 9 * HOUR, 20 * HOUR), diary: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("zone" as const), zone: fc.constantFrom(...ZONES) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("dayStart" as const), hour: fc.integer({ min: 0, max: 6 }) }) },
);
const worldArb = fc.record({
  base: fc.constantFrom(...BASES), startHour: fc.integer({ min: -30, max: 30 }),
  zone: fc.constantFrom(...ZONES), dayStart: fc.integer({ min: 0, max: 6 }),
  ops: fc.array(opArb, { minLength: 2, maxLength: 10 }),
});

afterAll(async () => { vi.useRealTimers(); resetDayClock(); await awaitAllDispatchers(); await pool.end(); });

describe.skipIf(!isTestDatabase())("focus records and diary lines land on their day (property)", () => {
  let who: ActorCtx;
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", who); await next(); });
  app.route("/tasks", tasksRouter);
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    expect(res.ok, `${method} ${path} → ${res.status} ${await res.clone().text()}`).toBe(true);
    return res.json() as Promise<any>;
  };

  beforeAll(async () => {
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Focus days', $1) RETURNING id`, [`focus-days-${Date.now()}`])).rows[0]!.id;
    registerShippedModules();
    await setModulesOn(WS, null);
  });

  let run = 0;
  async function play(w: typeof worldArb extends fc.Arbitrary<infer T> ? T : never): Promise<void> {
    vi.useFakeTimers({ toFake: ["Date"] });
    let now = Date.parse(`${w.base}T12:00:00Z`) + w.startHour * HOUR;
    vi.setSystemTime(now);
    const clock: Clock = { zone: w.zone, dayStart: w.dayStart };
    const apply = () => setDayClock({ timeZone: clock.zone, dayStartHour: clock.dayStart });
    apply();
    // a person of their own per run, with their own personal space: an empty diary
    who = await persistActor(WS, { id: "", name: `Person ${++run}`, type: "human", role: "admin" });
    const space = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND owner_actor_id = $2 AND kind = 'personal'`, [WS, who.id])).rows[0]!.id;

    const records: { id: string; startedAt: number }[] = [];
    const lines: { note: string; day: string }[] = [];
    const trace = [`base ${w.base} now ${new Date(now).toISOString()} ${clock.zone} day starts ${clock.dayStart}`];
    const fail = (m: string) => `${m}\nsteps:\n${trace.join("\n")}`;
    const pass = (ms: number) => { now += ms; vi.setSystemTime(now); };

    for (const op of w.ops) {
      trace.push(`${JSON.stringify(op)} @ ${new Date(now).toISOString()}`);
      if (op.k === "wait") pass(op.ms);
      else if (op.k === "zone") { clock.zone = op.zone; apply(); }
      else if (op.k === "dayStart") { clock.dayStart = op.hour; apply(); }
      else {
        const id = crypto.randomUUID();
        const startedAt = now;
        await send("POST", "/tasks/focus", { id });
        records.push({ id, startedAt });
        pass(op.ms);
        const note = `sentence-${records.length}-end`;
        const ended = await send("POST", `/tasks/focus/${id}/end`, { note, ...(op.diary ? { to_diary: true } : {}) });
        if (op.diary) {
          expect(ended.written.diary, fail(`J2 ${note} was not written`)).toBe(true);
          lines.push({ note, day: dayOf(startedAt, clock) });
        }
      }
    }

    // J1: ask every day around the records
    const days = new Set(records.flatMap((r) => [-1, 0, 1].map((d) => addDay(dayOf(r.startedAt, clock), d))));
    const listed: string[] = [];
    for (const day of days) {
      const answer = await send("GET", `/tasks/focus?day=${day}`);
      for (const session of answer.sessions as { id: string }[]) listed.push(`${day} ${session.id}`);
    }
    expect(listed.sort(), fail(`J1 the days' lists (${clock.zone}, day starts ${clock.dayStart})`))
      .toEqual(records.map((r) => `${dayOf(r.startedAt, clock)} ${r.id}`).sort());

    // J2, J3: what the diary holds
    const notes = (await q<{ title: string; markdown: string }>(
      `SELECT title, markdown FROM content_nodes WHERE workspace_id = $1 AND space_id = $2 AND deleted_at IS NULL AND node_type = 'content' AND NOT hidden`, [WS, space])).rows;
    expect(notes.map((n) => n.title).sort(), fail("J3 two notes for one day, or a note of no day"))
      .toEqual([...new Set(lines.map((l) => l.day))].sort());
    for (const line of lines) {
      const found = notes.flatMap((n) => Array.from({ length: n.markdown.split(line.note).length - 1 }, () => n.title));
      expect(found, fail(`J2 ${line.note}`)).toEqual([line.day]);
    }
    await awaitAllDispatchers();
  }

  it("J1–J3 over random focus records across midnight, clock changes and zone changes", async () => {
    await checkAsync(fc.asyncProperty(worldArb, play), RUN_CAP);
  }, 600_000);
});
