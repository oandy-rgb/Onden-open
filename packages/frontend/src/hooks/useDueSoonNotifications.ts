// Due-soon reminders — the foreground half of "remind me when it is due".
//
// While the app is OPEN this polls the existing agenda endpoint and fires a
// one-shot OS notification for each newly-due / newly-overdue task, and at a
// task's reminder moment. While it is CLOSED or the phone is locked (a frozen
// tab cannot run this), the server sends a Web Push for the same moment
// (backend modules/tasks/pushReminders.ts; the browser half is lib/webPush.ts,
// turned on together with the notification permission below) and public/sw.js
// shows it.
//
// One moment, one notification: the moment's rule is the one both sides share
// (@onden/markdown taskReminder), and a push uses the in-app notice's `tag`
// (`remind:<task>:<moment>`), so when this hook already showed it the push
// replaces it on screen instead of adding a second. Which half shows first is
// not decided: the same tag makes the second one an update of the first.
//
// Decision logic is the pure dueSoonNotify module. This hook owns the
// permission; lib/dueSoonRunner, loaded once it is granted, owns polling,
// de-dupe persistence and dispatching to the service-worker registration (so
// notificationclick → open task works on PWAs) with a desktop
// `new Notification` fallback.

import { useCallback, useEffect, useRef, useState } from "react";

import { getPushStatus, subscribePushStatus } from "../lib/pushStatus";

export type NotifyPermission = "default" | "granted" | "denied" | "unsupported";

const loadDueSoonRunner = () => import("../lib/dueSoonRunner");

function supported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export function useDueSoonNotifications(online: boolean) {
  const [permission, setPermission] = useState<NotifyPermission>(
    supported() ? Notification.permission : "unsupported",
  );
  const onlineRef = useRef(online);
  useEffect(() => { onlineRef.current = online; }, [online]);
  const runner = useRef<{ refresh: () => Promise<void> } | null>(null);

  const requestPermission = useCallback(async () => {
    if (!supported()) return;
    try {
      const result = await Notification.requestPermission();
      setPermission(result);
      // Same click, same permission: also get the reminders when the app is closed (a no-op where the server has no push).
      if (result === "granted") void loadDueSoonRunner().then((m) => m.enablePush()).catch(() => {});
    } catch {
      setPermission(Notification.permission);
    }
  }, []);

  // Lock-screen reminders can be turned on from Settings too: pick up the permission it asked for.
  useEffect(() => subscribePushStatus(() => {
    if (supported() && getPushStatus().subscribed) setPermission(Notification.permission);
  }), []);

  useEffect(() => {
    if (permission !== "granted") return;
    let alive = true;
    let stop: (() => void) | null = null;
    void loadDueSoonRunner().then((m) => {
      if (!alive) return;
      const started = m.startDueSoon(() => onlineRef.current);
      runner.current = started;
      stop = started.stop;
    }).catch(() => {}); // not fetched (no connection and never kept): the next start tries again
    return () => { alive = false; runner.current = null; stop?.(); };
  }, [permission]);

  const refresh = useCallback(async () => { await runner.current?.refresh(); }, []);

  return { permission, requestPermission, refresh };
}
