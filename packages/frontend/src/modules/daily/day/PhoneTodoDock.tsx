// 「待辦」 on a phone's Tasks calendar: the shared docked bottom panel (ui/DockedSheet) over the grid, above the
// bottom navigation. Its three heights:
//   bar  — one line, 「待辦」 and how many; the grid has the rest of the page
//   half — about half the screen; the grid above still scrolls and takes a dropped row
//   full — the whole list; picking a row up lowers it to half, so there is a calendar to drop on
// Open (half) or not (bar) is remembered on the device; full is not. Back and Esc go down one height at a time.
// The height changes by the handle, the bar or the header's buttons; a finger on the list only scrolls it.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChevronUp, Plus } from "lucide-react";
import { Button, DockedSheet, Pressable, SheetDockSizeButton, SheetHeader, type SheetDockHeight } from "../../../components/ui";
import { useDismiss } from "../../../hooks/useEscapeKey";
import { useT } from "../../../lib/i18n";
import { PREFS, usePersistedFlag } from "../../../lib/prefs";
import { onTaskCarryStart } from "../../../lib/taskDrag";
import { holdSurface } from "../../../lib/touchHold";

export default function PhoneTodoDock({ todo, count, onCreate }: { todo: ReactNode; count: ReactNode; onCreate?: () => void }) {
  const t = useT();
  const [open, setOpen] = usePersistedFlag(PREFS.tasksTodoUnfolded, false);
  const [full, setFull] = useState(false);
  const height: SheetDockHeight = !open ? "bar" : full ? "full" : "half";
  const change = useCallback((next: SheetDockHeight) => { setOpen(next !== "bar"); setFull(next === "full"); }, [setOpen]);
  useDismiss(() => change("half"), height === "full");
  useDismiss(() => change("bar"), height === "half");
  useEffect(() => (height === "full" ? onTaskCarryStart(() => change("half")) : undefined), [height, change]);

  const title = <>{t("To do")}{count}</>;
  const add = onCreate && <Button variant="icon" className="cal-todo-add" aria-label={t("Add task")} title={t("Add task")} onClick={onCreate}><Plus size={20} aria-hidden="true" /></Button>;
  return (
    <DockedSheet label={t("To do")} className="cal-todo-dock"
      dock={{
        height, onHeightChange: change,
        bar: <>
          <Pressable type="button" className="cal-todo-bar" aria-expanded={false} onClick={() => change("half")}>
            <span className="cal-todo-title">{title}</span>
            <ChevronUp size={20} aria-hidden="true" />
          </Pressable>
          {add}
        </>,
      }}>
      <SheetHeader title={<span className="cal-todo-title">{title}</span>} onClose={() => change("bar")} actions={<>{add}<SheetDockSizeButton height={height} onHeightChange={change} /></>} />
      <div className="cal-todo" ref={holdSurface}>{todo}</div>
    </DockedSheet>
  );
}
