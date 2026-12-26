// The running half of due-soon reminders (hooks/useDueSoonNotifications): it
// loads once notifications are allowed, so a device that never allowed them
// does not pay for it at boot. lib/offlineWarmup keeps it for offline.

import { serviceWorkerContainer } from "./storagePersist";
import { register } from "./liveInvalidation";
import {
  pendingDueNotices,
  pendingRemindNotices,
  type Agenda,
  type DueNotice,
} from "./dueSoonNotify";
import { nowDateTimeId, todayId, workspaceDayStartHour } from "./localDate";
// Direct import: the data layer is in the boot JS either way.
import { reads } from "./data";
import { PREFS, getPrefJson, setPrefJson } from "./prefs";
import { dictionariesReady } from "./i18n";
import { refreshPushStatus } from "./webPush";

export { enablePush } from "./webPush";

const POLL_MS = 5 * 60 * 1000; // every 5 minutes while the tab is open
// A reminder at a time is judged against the agenda already held, this often:
// the nudge lands within this long of the minute, without asking the server.
const REMIND_CHECK_MS = 15 * 1000;
const ICON = "/favicon.svg";

// The already-fired notice keys name this account's tasks, so they are kept
// per account. Private mode / quota: de-dupe degrades to per-session.
function readFired(): Set<string> {
  const arr = getPrefJson(PREFS.dueSoonFired);
  return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === "string")) : new Set();
}

function writeFired(keys: Set<string>): void {
  setPrefJson(PREFS.dueSoonFired, [...keys]);
}

/** Show one notice. Prefers the SW registration (clickable on PWA/mobile);
 *  falls back to a plain Notification on desktop browsers without an active SW. */
async function show(notice: DueNotice): Promise<void> {
  const options: NotificationOptions & { renotify?: boolean } = {
    body: notice.body,
    icon: ICON,
    badge: ICON,
    tag: notice.key, // collapse duplicate OS notifications for the same task
    requireInteraction: notice.urgent,
    data: { nodeId: notice.nodeId, taskId: notice.taskId, url: notice.nodeId ? `/?view=notes&node=${notice.nodeId}` : "/?view=tasks" },
  };
  try {
    const reg = await serviceWorkerContainer()?.ready;
    if (reg) {
      await reg.showNotification(notice.title, options);
      return;
    }
  } catch {
    /* fall through to the plain Notification path */
  }
  try {
    new Notification(notice.title, options);
  } catch {
    /* notification blocked at the OS level — nothing we can do, stay silent */
  }
}

const granted = () => "Notification" in window && Notification.permission === "granted";

/** Checks now, then every POLL_MS and when the tab is looked at again, until `stop`. */
export function startDueSoon(isOnline: () => boolean): { refresh: () => Promise<void>; stop: () => void } {
  let fired = readFired();
  let agenda: Agenda | null = null;

  // Reminders at a time (and what passed while the app was away): from the
  // agenda in hand. The fired set is written before the notice is shown, so a
  // second check, or another tab, cannot show the same moment twice.
  async function remind(): Promise<void> {
    await dictionariesReady();
    if (!granted() || !agenda) return;
    const { notices, firedKeys } = pendingRemindNotices(agenda, { ms: Date.now(), wall: nowDateTimeId(), dayStartHour: workspaceDayStartHour() }, fired);
    // Also when nothing is shown: keys of reminders that left the agenda (task finished, moved)
    // are dropped here, so the persisted set cannot grow with every task ever reminded.
    if (notices.length > 0 || firedKeys.size !== fired.size) {
      fired = firedKeys;
      writeFired(firedKeys);
    }
    for (const notice of notices) await show(notice);
  }

  // One poll cycle: fetch the agenda, decide what to fire, fire, persist.
  async function refresh(): Promise<void> {
    if (!granted() || !isOnline()) return;
    try {
      agenda = await reads.workspace.taskAgenda();
    } catch {
      return; // offline / not permitted — try again next interval
    }
    await dictionariesReady();
    const { notices, firedKeys } = pendingDueNotices(agenda, fired, todayId());
    fired = firedKeys;
    writeFired(firedKeys);
    for (const notice of notices) await show(notice);
    await remind();
  }

  void refreshPushStatus();
  void refresh();
  const id = window.setInterval(() => void refresh(), POLL_MS);
  const remindId = window.setInterval(() => void remind(), REMIND_CHECK_MS);
  // Re-check when the tab regains focus (laptop wakes, you come back from
  // an errand) — that's exactly when a busy parent wants the nudge.
  const unregisterVisible = register("visible", () => refresh());
  return {
    refresh,
    stop: () => {
      window.clearInterval(id);
      window.clearInterval(remindId);
      unregisterVisible();
    },
  };
}
