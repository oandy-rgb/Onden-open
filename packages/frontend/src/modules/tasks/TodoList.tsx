// 「待辦」 on the 日程 page's calendar: what has no day to be on, or could go on today. Three groups,
// each only when it has something:
//   可以排進今天的 — late tasks and ones due today or tomorrow (lib/tasks/todayCandidates); the first
//     few, 「看全部」 opens the rest in place. Rows carry 排到今天 and (late ones) 某天.
//   隨時 — open tasks with no day, then waiting ones whose day has passed, then a later day's with no time
//     (their day on the row; lib/tasks todoGroups).
//   某天 — parked ones.
// Every row is carried onto the calendar (a day, or an hour); 排到今天 and the task sheet's 何時做
// are the ways without dragging. The page (TasksMode) hands in the rows already drawn.

import { useState, type ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { Pressable } from "../../components/ui";
import EmptyState from "../../components/EmptyState";
import { CANDIDATES_SHOWN } from "../../lib/tasks";

type Group = { id: "today" | "anytime" | "someday"; title: string; rows: ReactNode[] };

type Props = {
  /** Late and due-soon rows, in their order. */
  candidates: ReactNode[];
  anytime: ReactNode[];
  someday: ReactNode[];
};

export default function TodoList({ candidates, anytime, someday }: Props) {
  const t = useT();
  const [all, setAll] = useState<ReadonlySet<Group["id"]>>(new Set());
  const groups: Group[] = [
    { id: "today", title: t("Can go on today · {n}", { n: candidates.length }), rows: candidates },
    { id: "anytime", title: t("Anytime · {n}", { n: anytime.length }), rows: anytime },
    { id: "someday", title: t("Someday · {n}", { n: someday.length }), rows: someday },
  ];
  const shown = groups.filter((group) => group.rows.length > 0);
  if (shown.length === 0) return <EmptyState size="inline" title={t("Everything has a day.")} />;
  return (
    <>
      {shown.map((group) => {
        const open = all.has(group.id);
        const hidden = group.rows.length - CANDIDATES_SHOWN;
        return (
          <section key={group.id} className="tk-group" aria-label={group.title}>
            <header className="tk-group-head">
              <h4 className="tk-group-title">{group.title}</h4>
              {hidden > 0 && (
                <Pressable type="button" className="tk-group-all" aria-expanded={open}
                  onClick={() => setAll((prev) => { const next = new Set(prev); if (open) next.delete(group.id); else next.add(group.id); return next; })}>
                  {open ? t("Show fewer") : t("See all ›")}
                </Pressable>
              )}
            </header>
            <ul className="tasks-list">{group.rows.filter((_, index) => open || index < CANDIDATES_SHOWN)}</ul>
          </section>
        );
      })}
    </>
  );
}
