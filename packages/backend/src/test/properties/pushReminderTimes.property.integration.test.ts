// Lock-screen reminders (modules/tasks/pushReminders.ts drainPushReminders, the server's every-minute pass) over a
// random life: the server is off for days, the pass runs late, the push service fails for a while, the workspace's zone
// and day start change, tasks are moved and finished, across spring-forward, fall-back, a leap day and a year end.
//
//  P1  never early: nothing is sent before the workspace's wall clock (or, for an exact moment, the clock) reaches it,
//      and never for a finished task;
//  P2  never twice: one (task, moment) is delivered at most once, however often the pass runs and whatever it retried;
//  P3  never skipped: a pass that runs while a moment is 0 – 11 h old, with the push service answering, has delivered it
//      by its end (a moment the server slept through for longer is dropped by design);
//  P4  the notification shows that moment's clock time in the workspace's zone.
//
// The reference clock is written here from Intl; a wall time that does not exist or happens twice is left out of P3.
// Run count: PROPS_RUNS (default 50: each run is a database session), seed PROPS_SEED.
// SAFETY: skips unless DATABASE_URL points at a *_test database.
// Replay: PROPS_SEED=<seed> PROPS_RUNS=<n> npx vitest run src/test/properties/pushReminderTimes

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import fc from "fast-check";
import * as webpush from "web-push";

let WS = "";
vi.mock("../../db.js", async (original) => ({ ...await original<typeof import("../../db.js")>(), getWorkspaceId: async () => WS }));

import { apiOnError } from "../../httpError.js";
import { pool, q } from "../../db.js";
import { resetDayClock, setDayClock } from "../../localDay.js";
import pushRouter from "../../routes/push.js";
import { mountModules } from "../../modules/index.js";
import { tasksModule } from "../../modules/tasks/index.js";
import { drainPushReminders } from "../../modules/tasks/pushReminders.js";
import { awaitAllDispatchers } from "../../services/dispatcherQueue.js";
import type { ActorCtx } from "../../types.js";
import { persistActor } from "../helpers/persistActor.js";
import { setWorkspaceOwner } from "../helpers/setOwner.js";
import { setModulesOn } from "../helpers/setModulesOn.js";
import { registerShippedModules } from "../helpers/registerShippedModules.js";
import { isTestDatabase } from "../helpers/testDatabase.js";
import { seedQ } from "../helpers/seedQ.js";
import { checkAsync } from "../helpers/propsConfig.js";

const RUN_CAP = process.env.PROPS_RUNS ? 1000 : 50; // the daily long run stays inside the file's time limit
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// ── reference clock ──────────────────────────────────────────────────────────
const formats = new Map<string, Intl.DateTimeFormat>();
/** YYYY-MM-DDTHH:MM the wall clock of `zone` reads at `at`. */
function wall(at: number, zone: string): string {
  let f = formats.get(zone);
  if (!f) formats.set(zone, f = new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }));
  const p = Object.fromEntries(f.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
/** The one instant the wall clock reads `text`, or null when it never or twice does. */
function instantOf(text: string, zone: string): number | null {
  const asUtc = Date.parse(`${text}:00Z`);
  const offsets = new Set([-DAY, DAY].map((d) => Date.parse(`${wall(asUtc + d, zone)}:00Z`) - (asUtc + d)));
  const hits = [...offsets].map((o) => asUtc - o).filter((at) => wall(at, zone) === text);
  return hits.length === 1 ? hits[0]! : null;
}
const addDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// ── the world ────────────────────────────────────────────────────────────────
const ZONES = ["UTC", "Asia/Taipei", "America/New_York", "Europe/Berlin", "Pacific/Pago_Pago", "Pacific/Kiritimati", "Australia/Lord_Howe"];
/** Days the runs start on: spring forward (US, EU), fall back, a leap day, a year end, an ordinary week. */
const BASES = ["2026-03-07", "2026-03-28", "2026-10-24", "2026-10-31", "2028-02-28", "2026-12-30", "2026-06-10"];
const TIMES = ["00:00", "00:30", "01:30", "02:30", "03:59", "09:00", "12:00", "23:59"];
type Kind = "wall" | "instant" | "start";
const taskArb = fc.record({ kind: fc.constantFrom<Kind>("wall", "instant", "start"), day: fc.integer({ min: 0, max: 3 }), time: fc.constantFrom(...TIMES) });
type Op =
  | { k: "wait"; ms: number }
  | { k: "goto"; task: number; offset: number } // on to around one task's moment (time only goes forward)
  | { k: "pass"; fails: boolean }
  | { k: "zone"; zone: string }
  | { k: "dayStart"; hour: number }
  | { k: "move"; task: number; day: number }
  | { k: "finish"; task: number };
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ k: fc.constant("wait" as const), ms: fc.constantFrom(MIN, 30 * MIN, HOUR, 5 * HOUR, 10 * HOUR, 13 * HOUR, DAY, 4 * DAY) }) },
  // the edges: just before, at, just after, late but inside the catch-up window, and past it
  { weight: 5, arbitrary: fc.record({ k: fc.constant("goto" as const), task: fc.nat(3), offset: fc.constantFrom(-30 * MIN, -MIN, 0, MIN, 2 * HOUR, 10 * HOUR, 13 * HOUR) }) },
  { weight: 6, arbitrary: fc.record({ k: fc.constant("pass" as const), fails: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("zone" as const), zone: fc.constantFrom(...ZONES) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("dayStart" as const), hour: fc.integer({ min: 0, max: 6 }) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("move" as const), task: fc.nat(3), day: fc.integer({ min: 0, max: 5 }) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("finish" as const), task: fc.nat(3) }) },
);
// half the walks up to a moment are followed by a pass at once: the edges are where a pass has something to get wrong
const stepArb: fc.Arbitrary<Op[]> = fc.oneof(
  { weight: 3, arbitrary: opArb.map((op) => [op]) },
  { weight: 1, arbitrary: fc.tuple(fc.nat(3), fc.constantFrom(-MIN, 0, MIN, 10 * HOUR), fc.boolean()).map(([task, offset, fails]): Op[] => [{ k: "goto", task, offset }, { k: "pass", fails }]) },
);
const worldArb = fc.record({
  base: fc.constantFrom(...BASES), zone: fc.constantFrom(...ZONES), dayStart: fc.integer({ min: 0, max: 6 }),
  startHour: fc.integer({ min: -24, max: 24 }),
  tasks: fc.array(taskArb, { minLength: 1, maxLength: 3 }), ops: fc.array(stepArb, { minLength: 4, maxLength: 14 }).map((steps) => steps.flat()),
});

afterAll(async () => { resetDayClock(); await awaitAllDispatchers(); await pool.end(); });

describe.skipIf(!isTestDatabase())("push reminders over a random life of the server (property)", () => {
  let owner: ActorCtx;
  const saved: Record<string, string | undefined> = {};
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", owner); await next(); });
  app.route("/api/push", pushRouter);
  const send = async (method: string, path: string, body: unknown) => {
    const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(res.ok, `${method} ${path} → ${res.status} ${await res.clone().text()}`).toBe(true);
    return res;
  };

  beforeAll(async () => {
    const keys = webpush.generateVAPIDKeys();
    for (const [name, value] of [["VAPID_PUBLIC_KEY", keys.publicKey], ["VAPID_PRIVATE_KEY", keys.privateKey], ["VAPID_SUBJECT", "mailto:test@example.com"]] as const) {
      saved[name] = process.env[name];
      process.env[name] = value;
    }
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Push times', $1) RETURNING id`, [`push-times-${Date.now()}`])).rows[0]!.id;
    owner = await persistActor(WS, { id: "", name: "Owner", type: "human", role: "admin" });
    await setWorkspaceOwner(WS, owner.id);
    await setModulesOn(WS, null);
    registerShippedModules();
    mountModules(app, [tasksModule]);
    const tag = `times-${Date.now()}`;
    await send("POST", "/api/push/subscriptions", { endpoint: `https://fcm.googleapis.com/fcm/send/${tag}`, p256dh: `p256dh-${tag}`, auth: `auth-${tag}` });
  });
  afterAll(() => {
    for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  });

  type Task = { id: string; kind: Kind; day: string; time: string; instant: string; done: boolean };
  async function play(w: typeof worldArb extends fc.Arbitrary<infer T> ? T : never): Promise<void> {
    let zone = w.zone;
    let dayStart = w.dayStart;
    setDayClock({ timeZone: zone, dayStartHour: dayStart });
    let now = Date.parse(`${w.base}T12:00:00Z`) + w.startHour * HOUR;
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1 AND title LIKE 'push %'`, [WS]);
    const tasks: Task[] = [];
    for (const [i, spec] of w.tasks.entries()) {
      const id = crypto.randomUUID();
      const day = addDay(w.base, spec.day);
      // an exact moment is written the way a client would: the UTC spelling of a moment around that day
      const instant = new Date(Date.parse(`${day}T${spec.time}:00Z`)).toISOString();
      const fields = spec.kind === "start" ? { when_date: day, time: spec.time } : { when_date: day, remind_at: spec.kind === "wall" ? `${day}T${spec.time}` : instant };
      await send("POST", "/api/tasks", { id, title: `push ${i}`, ...fields });
      tasks.push({ id, kind: spec.kind, day, time: spec.time, instant, done: false });
    }

    /** The moment of a task as things stand: its spelling and the instant it comes, null if that is no single instant. */
    const moment = (t: Task): { text: string; at: number | null } => {
      if (t.kind === "instant") return { text: t.instant, at: Date.parse(t.instant) };
      // the workspace day D runs to D+1 at the start hour: an earlier time of day is on the next calendar day
      const text = t.kind === "wall" ? `${t.day}T${t.time}` : `${Number(t.time.slice(0, 2)) < dayStart ? addDay(t.day, 1) : t.day}T${t.time}`;
      return { text, at: instantOf(text, zone) };
    };
    const delivered = new Set<string>();
    const trace = [`base ${w.base} now ${new Date(now).toISOString()} ${zone} day starts ${dayStart}; ${tasks.map((t) => `${t.id.slice(0, 4)}:${t.kind} ${moment(t).text}`).join(", ")}`];
    const fail = (m: string) => `${m}\nsteps:\n${trace.join("\n")}`;

    for (const op of w.ops) {
      trace.push(`${JSON.stringify(op)} @ ${new Date(now).toISOString()} wall ${wall(now, zone)}`);
      if (op.k === "wait") now += op.ms;
      else if (op.k === "goto") { const { at } = moment(tasks[op.task % tasks.length]!); if (at !== null) now = Math.max(now, at + op.offset); }
      else if (op.k === "zone") setDayClock({ timeZone: (zone = op.zone), dayStartHour: dayStart });
      else if (op.k === "dayStart") setDayClock({ timeZone: zone, dayStartHour: (dayStart = op.hour) });
      else if (op.k === "move") {
        const t = tasks[op.task % tasks.length]!;
        if (t.done) continue;
        t.day = addDay(w.base, op.day);
        // moved with the person's own new reminder (how the sheet writes it)
        t.instant = new Date(Date.parse(`${t.day}T${t.time}:00Z`)).toISOString();
        await send("PATCH", `/api/tasks/${t.id}`, t.kind === "start" ? { when_date: t.day } : { when_date: t.day, remind_at: t.kind === "wall" ? `${t.day}T${t.time}` : t.instant });
      } else if (op.k === "finish") {
        const t = tasks[op.task % tasks.length]!;
        await send("PATCH", `/api/tasks/${t.id}`, { status: "done" });
        t.done = true;
      } else {
        const got: { id: string; body: string }[] = [];
        await drainPushReminders({
          at: new Date(now),
          send: async (_sub, payload) => {
            const shown = JSON.parse(payload) as { body: string; data: { taskId: string } };
            if (!tasks.some((t) => t.id === shown.data.taskId)) return; // another test's leftover
            if (op.fails) throw Object.assign(new Error("push service is down"), { statusCode: 503 });
            got.push({ id: shown.data.taskId, body: shown.body });
          },
        });
        for (const push of got) {
          const t = tasks.find((x) => x.id === push.id)!;
          const m = moment(t);
          trace.push(`  sent ${t.id.slice(0, 4)} ${m.text}`);
          expect(t.done, fail(`P1 a finished task was sent: ${m.text}`)).toBe(false);
          if (t.kind === "instant") expect(now, fail(`P1 ${m.text} sent early`)).toBeGreaterThanOrEqual(m.at!);
          else expect(wall(now, zone) >= m.text, fail(`P1 ${m.text} sent at wall ${wall(now, zone)}`)).toBe(true);
          const key = `${t.id} ${m.text}`;
          expect(delivered.has(key), fail(`P2 ${m.text} delivered twice`)).toBe(false);
          delivered.add(key);
          expect(push.body, fail(`P4 ${m.text}`)).toBe(t.kind === "instant" ? wall(m.at!, zone).slice(11) : m.text.slice(11));
        }
        if (op.fails) continue;
        for (const t of tasks) {
          const m = moment(t);
          if (t.done || m.at === null) continue;
          const ago = now - m.at;
          // 11 h, not 12: the server compares wall clocks, and a clock change in between moves that edge by an hour
          if (ago >= 0 && ago <= 11 * HOUR) expect(delivered.has(`${t.id} ${m.text}`), fail(`P3 ${m.text} is ${ago / MIN} min old and was not sent`)).toBe(true);
        }
      }
    }
  }

  it("P1–P4 over random days, outages, failures, zone changes, moves and finishes", async () => {
    await checkAsync(fc.asyncProperty(worldArb, play), RUN_CAP);
  }, 600_000);
});
