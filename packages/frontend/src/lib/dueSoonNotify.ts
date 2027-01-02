// Due-soon reminders — the "nothing ever fires" gap (busy-parent persona #2).
//
// The agenda (GET /api/tasks/agenda) is a passive lens: you only see a due
// task if you happen to open Tasks. This module turns it into ACTIVE
// reminders — it decides which tasks deserve a one-shot OS notification and
// builds the notification payload. "Due" is about the task's deadline (期限),
// never the day it is to be done: the agenda's own buckets sort by that day,
// so they are not used here. The browser-/SW-side plumbing lives in
// hooks/useDueSoonNotifications.ts; this file is pure so it can be unit-tested
// without a DOM, a service worker, or a network.
//
// De-dupe contract: a task fires AT MOST ONCE per (id, deadline bucket) per device. The
// caller persists the set of already-fired keys (localStorage) and feeds it
// back in; we never re-notify the same overdue task on every poll. A task that
// moves overdue→today (a new day rolled over) is a NEW key, so it fires again
// once — which is the desired "it's due today now" nudge.

import { REMIND_CATCH_UP_MS, taskBucket, dueReminderMoment, reminderAgoMs, reminderKey, reminderStatusOpen, type ReminderNow as Now } from "@onden/markdown";
import { reminderMoments } from "@onden/markdown/task-spans";
import { t as tr } from "./i18n";

/** The agenda task shape returned by GET /api/tasks/agenda. */
export type AgendaTask = {
  id: string;
  /** The task's note; null for a standalone task. */
  node_id: string | null;
  node_title: string;
  title: string;
  status: string;
  due_date: string | null;
  /** YYYY-MM-DD, the last day it may be done. */
  deadline?: string | null;
  recur: string | null;
  bucket: string;
  /** When to remind: an ISO instant, or YYYY-MM-DDTHH:MM in the workspace's zone. */
  remind_at?: string | null;
  /** HH:MM it starts, on the day `due_date`. */
  time?: string | null;
  /** Its list of times (@onden/markdown taskSpans): each one reminds. */
  times?: string | null;
};

export type Agenda = { buckets: Record<string, AgendaTask[]>; count: number };

/** A ready-to-show notification for one due/overdue task. */
export type DueNotice = {
  /** Stable de-dupe key: `${bucket}:${id}`. One fire per key per device. */
  key: string;
  taskId: string;
  /** Node to open when the notification is clicked. */
  nodeId: string | null;
  title: string;
  body: string;
  /** Overdue is the louder, attention-requiring tier. */
  urgent: boolean;
};

/** Deadline buckets that warrant an active reminder. A deadline still ahead is
 *  left to the passive lens — only what's due NOW (or already late) interrupts. */
const NOTIFY_BUCKETS = ["overdue", "today"] as const;

const REMIND_KEY_PREFIX = "remind:";
const isRemindKey = (key: string): boolean => key.startsWith(REMIND_KEY_PREFIX);

/** The fired set to keep: keys of this kind that are still live, every key of
 *  the other kind untouched (the other check owns pruning those), and the new
 *  notices. Both checks share one persisted set, so neither may drop the
 *  other's keys or that one would fire again on the next poll. */
function keepFired(alreadyFired: ReadonlySet<string>, ownsKey: (key: string) => boolean, live: ReadonlySet<string>, notices: readonly DueNotice[]): Set<string> {
  const kept = new Set<string>();
  for (const key of alreadyFired) if (!ownsKey(key) || live.has(key)) kept.add(key);
  for (const n of notices) kept.add(n.key);
  return kept;
}

function dueKey(t: AgendaTask): string {
  return `${t.bucket}:${t.id}`;
}

function noticeBody(t: AgendaTask): string {
  if (t.bucket === "overdue") return tr("Overdue since {date} · {title}", { date: t.deadline!, title: t.node_title });
  return tr("Due today · {title}", { title: t.node_title });
}

/**
 * The open tasks whose deadline is today or past, each with the deadline's
 * bucket in place of the agenda's. Order: overdue first (most urgent), then
 * today; stable within a bucket (server order preserved). `today` is the
 * workspace's day.
 */
export function dueTasks(agenda: Agenda | null | undefined, today: string): AgendaTask[] {
  const open = allTasks(agenda).filter((t) => reminderStatusOpen(t.status));
  return NOTIFY_BUCKETS.flatMap((bucket) =>
    open.filter((t) => taskBucket({ status: t.status, when: t.deadline }, today) === bucket).map((t) => ({ ...t, bucket })));
}

/** More deadlines than this found past at once are told in one notice: the first run after notifications are
 *  allowed (or after the rule for "due" changes) can find every old one. */
const LATE_ONE_BY_ONE = 5;

function manyLateNotice(tasks: readonly AgendaTask[]): DueNotice {
  const names = tasks.filter((_, index) => index < LATE_ONE_BY_ONE).map((task) => tr("“{title}”", { title: task.title })).join(tr(", "));
  return {
    key: "overdue:many", taskId: "", nodeId: null, urgent: true,
    title: tr("{n} tasks are past their deadline", { n: tasks.length }),
    body: tasks.length > LATE_ONE_BY_ONE ? `${names}…` : names,
  };
}

/** Whether the moment spelled in a `remind:<task>:<moment>` key is older than the catch-up window
 *  (so it can never be due again) or is no time at all. */
function pastCatchUp(key: string, now: Now): boolean {
  const text = key.slice(key.indexOf(":", REMIND_KEY_PREFIX.length) + 1);
  const ago = reminderAgoMs({ text, instant: /(?:Z|[+-]\d\d:?\d\d)$/.test(text) }, now);
  return !(ago <= REMIND_CATCH_UP_MS);
}

/** Every task the agenda holds, in every bucket (upcoming, unscheduled… too): a deadline or a
 *  reminder comes by itself, whatever day the task is to be done. */
function allTasks(agenda: Agenda | null | undefined): AgendaTask[] {
  return Object.values(agenda?.buckets ?? {}).flat();
}

/**
 * Decide which due tasks to fire RIGHT NOW given what has already fired.
 * Returns the notices to show plus the updated fired-key set to persist.
 * Pure: no Date.now, no I/O — `today` is given.
 */
export function pendingDueNotices(
  agenda: Agenda | null | undefined,
  alreadyFired: ReadonlySet<string>,
  today: string,
): { notices: DueNotice[]; firedKeys: Set<string> } {
  const tasks = dueTasks(agenda, today);
  const liveKeys = new Set(tasks.map(dueKey));
  const notices: DueNotice[] = [];

  for (const t of tasks) {
    const key = dueKey(t);
    if (alreadyFired.has(key)) continue;
    notices.push({
      key,
      taskId: t.id,
      nodeId: t.node_id,
      title: t.bucket === "overdue" ? tr("Overdue: {title}", { title: t.title }) : tr("Due today: {title}", { title: t.title }),
      body: noticeBody(t),
      urgent: t.bucket === "overdue",
    });
  }

  // Keep only keys that are still live so the persisted set can't grow forever
  // and so a task that leaves then re-enters a bucket can fire again.
  const firedKeys = keepFired(alreadyFired, (key) => !isRemindKey(key), liveKeys, notices);
  // Every task counts as told, also when one notice speaks for all the late ones.
  const late = tasks.filter((t) => t.bucket === "overdue" && !alreadyFired.has(dueKey(t)));
  if (late.length <= LATE_ONE_BY_ONE) return { notices, firedKeys };
  return { notices: [manyLateNotice(late), ...notices.filter((n) => !n.urgent)], firedKeys };
}

// ── Reminders at a time ──────────────────────────────────────────────────
// A task with a reminder (or a start time) is nudged when that moment comes,
// while the app is open: the hook checks every few seconds against the agenda
// it holds, and when the app comes back it catches up on what passed while it
// was away. Each (task, moment) fires once per device. A browser tab cannot be
// woken while the screen is locked, so a nudge then arrives when the app is
// opened again, not on the minute (docs/architecture/day-timeline.md).

export { REMIND_CATCH_UP_MS, reminderMoment } from "@onden/markdown";
export type { Now };

/** Reminders whose moment has come and not fired yet, with the fired set to
 *  keep. Pure: `now` is given. */
export function pendingRemindNotices(
  agenda: Agenda | null | undefined,
  now: Now,
  alreadyFired: ReadonlySet<string>,
): { notices: DueNotice[]; firedKeys: Set<string> } {
  const notices: DueNotice[] = [];
  const live = new Set<string>();
  // A fired reminder is remembered while its task is in the agenda, and after that until its moment can
  // no longer be caught up: a task finished and reopened must not say the same moment again.
  for (const key of alreadyFired) if (isRemindKey(key) && !pastCatchUp(key, now)) live.add(key);
  for (const task of allTasks(agenda)) {
    if (!reminderStatusOpen(task.status)) continue;
    for (const moment of reminderMoments(task, now.dayStartHour)) live.add(reminderKey(task.id, moment));
    const moment = dueReminderMoment(task, now);
    if (!moment) continue;
    const key = reminderKey(task.id, moment);
    if (alreadyFired.has(key)) continue;
    notices.push({
      key, taskId: task.id, nodeId: task.node_id, urgent: false,
      title: tr("Reminder: {title}", { title: task.title }),
      body: task.node_title ? tr("In “{note}”", { note: task.node_title }) : tr("Time to start"),
    });
  }
  return { notices, firedKeys: keepFired(alreadyFired, isRemindKey, live, notices) };
}

/** Count of tasks that currently warrant attention — for an in-app badge. */
export function dueSoonCount(agenda: Agenda | null | undefined, today: string): number {
  return dueTasks(agenda, today).length;
}
