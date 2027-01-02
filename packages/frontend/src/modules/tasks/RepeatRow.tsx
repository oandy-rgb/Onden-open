// 重複 as one row of settings: the rule as pills, a custom one, and how it counts. The same repeat rules wherever
// it is set; drawn under the day's hours in 「安排時間」.

import { useState } from "react";
import { parseRecur } from "@onden/markdown";
import { Pressable, Select, TextField } from "../../components/ui";
import { useT } from "../../lib/i18n";
import { classNames } from "../../lib/utils";
import { recurPreset, type TaskChanges, type TaskItem } from "../../lib/tasks";
import { ChoiceRow as Row } from "./ChoiceRow";
import "./tasks.css";

export function Pill({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return <Pressable type="button" className={classNames("tk-pill", on && "tk-pill--on")} aria-pressed={on} onClick={onClick}>{children}</Pressable>;
}

export function RepeatRow({ task, change }: { task: TaskItem; change: (changes: TaskChanges) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const preset = recurPreset(task.recur);
  const rule = task.recur ? parseRecur(task.recur) : null;
  const unitText = { d: t("days"), w: t("weeks"), m: t("months") } as const;
  const text = preset === "none" ? null
    : preset === "1d" ? t("Every day") : preset === "1w" ? t("Every week") : preset === "1m" ? t("Every month")
    : rule ? `${t("Every")} ${rule.n} ${unitText[rule.unit as keyof typeof unitText] ?? ""}`.trim() : t("Custom…");
  const pick = (recur: string) => { setCustom(false); change({ recur }); };

  return (
    <Row label={t("Repeat")} value={text} unset={t("No repeat")} open={open} onToggle={() => setOpen(!open)}>
      <div className="tk-pills">
        <Pill on={preset === "1d"} onClick={() => pick("1d")}>{t("Every day")}</Pill>
        <Pill on={preset === "1w"} onClick={() => pick("1w")}>{t("Every week")}</Pill>
        <Pill on={preset === "1m"} onClick={() => pick("1m")}>{t("Every month")}</Pill>
        <Pill on={preset === "custom" || custom} onClick={() => setCustom(!custom)}>{t("Custom…")}</Pill>
        {task.recur && <Pill on={false} onClick={() => { setCustom(false); setOpen(false); change({ recur: null }); }}>{t("Clear")}</Pill>}
      </div>
      {(custom || preset === "custom") && (
        <div className="tk-sheet-custom">
          <span>{t("Every")}</span>
          <TextField type="number" min={1} className="tk-sheet-input tk-sheet-input--n" aria-label={t("Repeat every")}
            defaultValue={rule?.n ?? 2}
            onChange={(e) => { const n = Math.floor(Number(e.target.value)); if (n >= 1) change({ recur: `${n}${rule?.unit ?? "d"}` }); }} />
          <Select className="tk-sheet-input" aria-label={t("Repeat unit")} value={rule?.unit ?? "d"}
            onChange={(e) => change({ recur: `${rule?.n ?? 2}${e.target.value}` })}>
            <option value="d">{t("days")}</option>
            <option value="w">{t("weeks")}</option>
            <option value="m">{t("months")}</option>
          </Select>
        </div>
      )}
      {task.recur && (
        <div className="tk-pills" role="group" aria-label={t("Count from")}>
          <span className="tk-sheet-loose-label">{t("Count from")}</span>
          <Pill on={task.recurMode === "fixed"} onClick={() => change({ recur_mode: "fixed" })}>{t("On schedule")}</Pill>
          <Pill on={task.recurMode === "after"} onClick={() => change({ recur_mode: "after" })}>{t("From completion")}</Pill>
        </div>
      )}
    </Row>
  );
}
