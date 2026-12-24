import { ChevronRight } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Pressable } from "../components/ui";
import { useT } from "../lib/i18n";
import "./DataRow.css";

/** The one kind of settings row: the name on the left with at most two muted lines
 *  under it, the control or value on the right (a switch, a short choice, one small
 *  button). `onOpen` makes the whole row a button with an arrow that opens a step.
 *  `children` is what does not fit beside the name (a field, picture choices,
 *  progress, results, errors) and spans the row. The control group is named by the
 *  title so the generic button texts ("Choose file…") stay distinguishable. */
export function DataRow({ title, hint, note, action, value, onOpen, icon, children, className }: {
  title: string;
  /** A hook for the widget that owns the row (tests find it by this). */
  className?: string;
  hint?: ReactNode;
  /** A second line under the hint: what the action leaves out. */
  note?: ReactNode;
  action?: ReactNode;
  /** The current choice, beside the arrow of a row that opens. */
  value?: ReactNode;
  onOpen?: () => void;
  icon?: ReactNode;
  children?: ReactNode;
}) {
  const titleId = useId();
  const text = (
    <>
      {icon && <span className="settings-data-row-icon" aria-hidden="true">{icon}</span>}
      <span className="settings-data-row-text">
        <span id={titleId} className="settings-data-row-title">{title}</span>
        {hint && <span className="settings-data-row-hint">{hint}</span>}
        {note && <span className="settings-data-row-hint">{note}</span>}
      </span>
    </>
  );
  return (
    <div className={className ? `settings-data-row ${className}` : "settings-data-row"}>
      {onOpen ? (
        <Pressable type="button" className="settings-data-row-open" onClick={onOpen}>
          {text}
          {value && <span className="settings-data-row-value">{value}</span>}
          <ChevronRight size={20} className="settings-data-row-chevron" aria-hidden="true" />
        </Pressable>
      ) : (
        <div className="settings-data-row-head">
          {text}
          {action && <div className="settings-data-row-action" role="group" aria-labelledby={titleId}>{action}</div>}
        </div>
      )}
      {children && <div className="settings-data-row-extra">{children}</div>}
    </div>
  );
}

/** The options of a settings row's list (`<Select>`). For a setting kept on this device the list
 *  that opens is headed by its name and 「this device only」: said where the person chooses, and
 *  read by a screen reader as the group's name. */
export function ChoiceOptions({ title, onThisDevice, options }: {
  title: string;
  onThisDevice: boolean;
  options: ReadonlyArray<{ value: string; label: string }>;
}) {
  const t = useT();
  const list = options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>);
  return onThisDevice ? <optgroup label={t("{setting} · this device only", { setting: title })}>{list}</optgroup> : <>{list}</>;
}
