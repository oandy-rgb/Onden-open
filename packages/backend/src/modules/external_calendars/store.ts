// External calendars: the rows (migration 160) and the one place that writes them.
//
// Personal by construction: every statement is keyed by actor_id, nothing here is
// space-scoped, and no domain event is recorded (a subscription is a setting with
// no history to restore). Writes run under the workspace event lock like the RSS
// settings (spine/eventTransaction); the address is stored only as ciphertext.

import { sql } from "kysely";
import { allowUnstampedWrite } from "../../db.js";
import { db, numberedSql } from "../../dbKysely.js";
import { mutatePersonal } from "../../spine/mutate.js";
import { isTemporarySessionActor, personalDataOwnerId } from "../../spine/authority.js";
import { withEventTransaction } from "../../spine/eventTransaction.js";
import { openSecret, sealSecret } from "../../services/serverSecret.js";
import { dayClock, localDayId, sqlDayStart, addDays } from "../../localDay.js";
import { StatusError } from "../../statusError.js";
import type { ActorCtx } from "../../types.js";
import type { CalendarInstance } from "./ical.js";

export type CalendarRow = {
  id: string; name: string; color: string; host: string; enabled: boolean;
  last_fetched_at: string | null; last_error: string | null;
};

const calendarColumns = [sql<string>`id::text`.as("id"), "name", "color", "url_host as host", "enabled", "last_fetched_at", "last_error"] as const;
// last_fetched_at is a Date from the driver; CalendarRow says string because the routes serialise it before anyone reads it.
const toCalendar = (row: object): CalendarRow => row as CalendarRow;

/** One person may keep this many calendars: each is a fetch every 15 minutes. */
export const MAX_CALENDARS_PER_PERSON = 10;

/** What a temporary session reads of a calendar: no address host and no fetch error (those serve the settings page it cannot use; the
 *  error text can name the address). The address itself is stored sealed and is never in any answer. */
function forReader(actor: ActorCtx, row: CalendarRow): CalendarRow {
  return isTemporarySessionActor(actor) ? { ...row, host: "", last_error: null } : row;
}

/** What a temporary session reads of an EVENT: the time and that the person is busy, nothing else. A location or a description often carries a meeting link and its password
 *  (a value that is a capability), a title says what the person does, and the calendar is not limited by space: a 62-day window at a time reads the whole history. The calendar's
 *  own name and colour stay. Held back until the owner decides whether a session may see more (docs/architecture/proposals/sessions-reads-own-2026-11-17.md). */
const BUSY_TITLE = "忙碌";
function eventForReader(actor: ActorCtx, event: DayEvent): DayEvent {
  return isTemporarySessionActor(actor) ? { ...event, title: BUSY_TITLE, location: "", description: "" } : event;
}

/** The calendars of the person the caller reads for (personalDataOwnerId: a session reads its person's). */
export async function listCalendars(actor: ActorCtx): Promise<CalendarRow[]> {
  const rows = (await db.selectFrom("external_calendars").select(calendarColumns).where("actor_id", "=", personalDataOwnerId(actor)).orderBy("created_at").orderBy("id").execute()).map(toCalendar);
  return rows.map((row) => forReader(actor, row));
}

export async function getCalendar(actor: ActorCtx, id: string): Promise<CalendarRow | null> {
  const found = await db.selectFrom("external_calendars").select(calendarColumns).where("actor_id", "=", personalDataOwnerId(actor)).where("id", "=", id).executeTakeFirst();
  return found ? forReader(actor, toCalendar(found)) : null;
}

export async function addCalendar(
  workspaceId: string, actor: ActorCtx,
  input: { id: string; name: string; color: string; href: string; host: string },
): Promise<CalendarRow | "limit"> {
  return mutatePersonal({ actor, workspaceId, apply: async ({ actor: current }) => {
    const count = Number((await db.selectFrom("external_calendars").select(sql<string>`count(*)`.as("n")).where("actor_id", "=", current.id).executeTakeFirstOrThrow()).n);
    if (count >= MAX_CALENDARS_PER_PERSON) return "limit" as const;
    const saved = await db.insertInto("external_calendars")
      .values({ id: input.id, workspace_id: workspaceId, actor_id: current.id, name: input.name, color: input.color, url_ciphertext: sealSecret("external-calendar", input.id, input.href), url_host: input.host })
      .onConflict((conflict) => conflict.column("id").doUpdateSet((eb) => ({ id: eb.ref("external_calendars.id") }))
        .where((eb) => eb("external_calendars.actor_id", "=", eb.ref("excluded.actor_id"))))
      .returning(calendarColumns).executeTakeFirst();
    // The id belongs to someone else's calendar: say nothing about it.
    if (!saved) throw new StatusError(404, "not_found");
    return toCalendar(saved);
  } });
}

export async function changeCalendar(
  workspaceId: string, actor: ActorCtx, id: string,
  patch: { name?: string; color?: string; enabled?: boolean },
): Promise<CalendarRow | null> {
  return mutatePersonal({ actor, workspaceId, apply: async ({ actor: current }) => {
    const changed = await db.updateTable("external_calendars")
      .set({ name: sql`COALESCE(${patch.name ?? null}, name)`, color: sql`COALESCE(${patch.color ?? null}, color)`, enabled: sql`COALESCE(${patch.enabled ?? null}, enabled)` })
      .where("actor_id", "=", current.id).where("id", "=", id).returning(calendarColumns).executeTakeFirst();
    return changed ? toCalendar(changed) : null;
  } });
}

export async function removeCalendar(workspaceId: string, actor: ActorCtx, id: string): Promise<boolean> {
  return mutatePersonal({ actor, workspaceId, apply: async ({ actor: current }) => {
    const removed = await db.deleteFrom("external_calendars").where("actor_id", "=", current.id).where("id", "=", id).executeTakeFirst();
    return Number(removed.numDeletedRows) > 0;
  } });
}

/** The saved address, for the fetch only. Never put its result in a response, a log or an event. */
export async function loadCalendarUrl(id: string): Promise<string | null> {
  const row = await db.selectFrom("external_calendars").select("url_ciphertext").where("id", "=", id).executeTakeFirst();
  return row ? openSecret("external-calendar", id, row.url_ciphertext) : null;
}

/** Calendars the 15-minute pass should fetch: switched on, not tried in the last `minAgeMs`. */
export async function dueCalendars(minAgeMs: number): Promise<Array<{ id: string; workspace_id: string }>> {
  return db.selectFrom("external_calendars").select([sql<string>`id::text`.as("id"), sql<string>`workspace_id::text`.as("workspace_id")])
    .where("enabled", "=", true)
    .where(sql<boolean>`(last_attempt_at IS NULL OR last_attempt_at <= now() - make_interval(secs => ${minAgeMs / 1000}))`)
    .orderBy("last_attempt_at", (order) => order.nullsFirst()).limit(200).execute();
}

/** The calendar's owner and when it was last tried, for the manual-refresh cooldown. */
export async function lastAttemptAt(actorId: string, id: string): Promise<Date | null | undefined> {
  const row = await db.selectFrom("external_calendars").select("last_attempt_at as t").where("actor_id", "=", actorId).where("id", "=", id).executeTakeFirst();
  return row ? row.t : undefined;
}

export type FetchOutcome = { ok: true; instances: CalendarInstance[] } | { ok: false; reason: "unreachable" | "not_calendar" | "too_large" | "blocked" };

// The columns a fetch writes (last_attempt_at, last_fetched_at, last_error) are the fetching node's own state, not
// stamped data (causal-stamps proposal §4.1: "事件每次抓取整批換，不複製"), and a background pass has no person to author a stamp.
const FETCH_STATE_REASON = "calendar fetch state belongs to the node that fetched it";

/** Record what a fetch found. A good fetch replaces the calendar's events whole; a failed one keeps the last good events and only notes the reason. */
export async function saveFetchResult(workspaceId: string, id: string, outcome: FetchOutcome): Promise<void> {
  await withEventTransaction(workspaceId, async () => {
    if (!outcome.ok) {
      await allowUnstampedWrite(FETCH_STATE_REASON, () => db.updateTable("external_calendars").set({ last_attempt_at: sql`now()`, last_error: outcome.reason }).where("id", "=", id).execute());
      return;
    }
    const alive = await allowUnstampedWrite(FETCH_STATE_REASON, () => db.updateTable("external_calendars")
      .set({ last_attempt_at: sql`now()`, last_fetched_at: sql`now()`, last_error: null }).where("id", "=", id).returning("id").execute());
    if (!alive.length) return; // deleted while the fetch ran
    await db.deleteFrom("external_calendar_events").where("calendar_id", "=", id).execute();
    const rows = outcome.instances;
    for (let i = 0; i < rows.length; i += 200) {
      await db.insertInto("external_calendar_events").values(rows.slice(i, i + 200).map((e) => ({
        calendar_id: id, instance_key: e.key, title: e.title, location: e.location, description: e.description, all_day: e.allDay,
        starts_at: sql<Date>`${e.startsAt}::timestamptz`, ends_at: sql<Date>`${e.endsAt}::timestamptz`,
        start_date: sql<Date | null>`${e.startDate}::date`, end_date: sql<Date | null>`${e.endDate}::date`,
      }))).onConflict((conflict) => conflict.doNothing()).execute();
    }
  });
}

export type DayEvent = {
  id: string; calendar_id: string; calendar_name: string; color: string;
  title: string; location: string; description: string; all_day: boolean;
  starts_at: string; ends_at: string;
  /** Workspace days the event touches: first and last (inclusive). */
  start_day: string; end_day: string;
};

/** The caller's events that touch the workspace days from..to (inclusive), from calendars that are switched on (a session reads its person's). */
export async function eventsBetween(actor: ActorCtx, from: string, to: string): Promise<DayEvent[]> {
  // The overlap test is written over its own two values: $1 is `from`, $2 is `to`.
  const overlaps = numberedSql<boolean>(
    `(CASE WHEN e.all_day THEN e.start_date <= $2::date AND e.end_date > $1::date
           ELSE e.starts_at < ${sqlDayStart("$2::date + 1")} AND e.ends_at >= ${sqlDayStart("$1::date")} END)`, [from, to]);
  const rows = await db.selectFrom("external_calendar_events as e").innerJoin("external_calendars as c", "c.id", "e.calendar_id")
    .select([
      sql<string>`e.calendar_id::text`.as("calendar_id"), "e.instance_key", "c.name", "c.color", "e.title", "e.location", "e.description", "e.all_day", "e.starts_at", "e.ends_at",
      sql<string | null>`to_char(e.start_date, 'YYYY-MM-DD')`.as("start_date"), sql<string | null>`to_char(e.end_date, 'YYYY-MM-DD')`.as("end_date"),
    ])
    .where("c.actor_id", "=", personalDataOwnerId(actor)).where("c.enabled", "=", true).where(overlaps)
    .orderBy("e.starts_at").orderBy("e.instance_key").execute();
  const clock = dayClock();
  return rows.map((r): DayEvent => {
    const startDay = r.all_day ? r.start_date! : localDayId(r.starts_at, clock);
    // The last instant of a timed event is exclusive: one ending exactly at the next day's start stays on the first day.
    const endDay = r.all_day ? addDays(r.end_date!, -1) : localDayId(new Date(Math.max(r.starts_at.getTime(), r.ends_at.getTime() - 1)), clock);
    return eventForReader(actor, {
      id: `${r.calendar_id}:${r.instance_key}`, calendar_id: r.calendar_id, calendar_name: r.name, color: r.color,
      title: r.title, location: r.location, description: r.description, all_day: r.all_day,
      starts_at: r.starts_at.toISOString(), ends_at: r.ends_at.toISOString(), start_day: startDay, end_day: endDay,
    });
  });
}
