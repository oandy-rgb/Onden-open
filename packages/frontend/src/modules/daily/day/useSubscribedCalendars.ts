// The subscribed calendars for the Tasks calendar's left column (CalendarSources): the server's list (the ones turned
// on); offline, the calendars the events kept on this device came from. null while the feature is off.

import { useEffect, useMemo, useState } from "react";
import { useShellFeature } from "../../../hooks/useShellFeature";
import { reads } from "../../../lib/data";
import type { ExternalCalendar, ExternalEvent } from "../../../lib/externalCalendars";

type CalendarSource = { id: string; name: string; color: string };

export function useSubscribedCalendars(events: readonly ExternalEvent[]): readonly CalendarSource[] | null {
  const on = useShellFeature("ext-calendars");
  const [listed, setListed] = useState<readonly CalendarSource[] | null>(null);
  useEffect(() => {
    if (!on) return;
    let cancelled = false;
    reads.workspace.externalCalendars<{ calendars?: ExternalCalendar[] }>().then(
      (reply) => {
        if (cancelled || !Array.isArray(reply?.calendars)) return;
        setListed(reply.calendars.filter((cal) => cal.enabled).map(({ id, name, color }) => ({ id, name, color })));
      },
      () => { /* offline: the events say which calendars there are */ },
    );
    return () => { cancelled = true; };
  }, [on]);
  const seen = useMemo(() => {
    const byId = new Map<string, CalendarSource>();
    for (const e of events) if (!byId.has(e.calendar_id)) byId.set(e.calendar_id, { id: e.calendar_id, name: e.calendar_name, color: e.color });
    return [...byId.values()];
  }, [events]);
  if (!on) return null;
  return listed ?? seen;
}
