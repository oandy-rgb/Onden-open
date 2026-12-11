// A titled group of task rows on the Tasks page (the list it shows while the calendar is off).

import type { ReactNode } from "react";
import { classNames } from "../../lib/utils";

type SectionProps = { title: string; tone?: "soon"; count?: number; note?: string; action?: ReactNode; className?: string; children: ReactNode };

/** A titled group of task rows: the title with its count, an optional note and a button at the right end. */
export function TaskSection({ title, tone, count, note, action, className, children }: SectionProps) {
  return (
    <section className={classNames("tasks-section", className)} aria-label={title}>
      <header className="tasks-section-head">
        <h3 className={classNames("tasks-section-title", tone === "soon" && "tasks-section-title--soon")}>
          {title}{count !== undefined && <span className="tasks-mode-count">{count}</span>}
        </h3>
        {note && <span className="tasks-section-note">{note}</span>}
        {action}
      </header>
      {children}
    </section>
  );
}
