import { ChevronDown, ChevronRight } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ReactNode, type SelectHTMLAttributes } from "react";
import { Pressable, Select } from "../components/ui";
import { useT } from "../lib/i18n";
import "./DataRow.css";

/** The one kind of settings row: the name on the left with at most two muted lines
 *  under it, the control on the right (a switch, a short choice, one small
 *  button). `onOpen` makes the whole row a button with an arrow that opens a step.
 *  `children` is what does not fit beside the name (a field, picture choices,
 *  progress, results, errors) and spans the row. The control group is named by the
 *  title so the generic button texts ("Choose file…") stay distinguishable.
 *
 *  `opens` makes the row its name alone: pressing it opens the step under it, where
 *  the current value, `note`, `action` and `children` are, so what an action replaces or leaves
 *  out is read where the person decides. A closed step stays mounted (a running
 *  restore goes on being followed). `alert` is a state the person must see without
 *  opening anything. */
export function DataRow({ title, hint, note, action, onOpen, opens, alert, icon, children, className }: {
  title: string;
  /** A hook for the widget that owns the row (tests find it by this). */
  className?: string;
  hint?: ReactNode;
  /** A second line under the hint: what the action leaves out. */
  note?: ReactNode;
  action?: ReactNode;
  onOpen?: () => void;
  opens?: boolean;
  alert?: ReactNode;
  icon?: ReactNode;
  children?: ReactNode;
}) {
  const titleId = useId();
  const stepId = useId();
  const [open, setOpen] = useState(false);
  const rowClass = className ? `settings-data-row ${className}` : "settings-data-row";
  const control = action && <div className="settings-data-row-action" role="group" aria-labelledby={titleId}>{action}</div>;
  const text = (
    <>
      {icon && <span className="settings-data-row-icon" aria-hidden="true">{icon}</span>}
      <span className="settings-data-row-text">
        <span id={titleId} className="settings-data-row-title phone-list-text">{title}</span>
        {!opens && hint && <span className="settings-data-row-hint">{hint}</span>}
        {!opens && note && <span className="settings-data-row-hint">{note}</span>}
      </span>
    </>
  );
  if (opens) {
    return (
      <div className={rowClass}>
        <Pressable type="button" className="settings-data-row-open" aria-expanded={open} aria-controls={stepId} onClick={() => setOpen(!open)}>
          {text}
          <ChevronDown size={20} className="settings-data-row-chevron" aria-hidden="true" />
        </Pressable>
        {alert && <div className="settings-data-row-extra">{alert}</div>}
        <div id={stepId} className="settings-data-row-step" hidden={!open}>
          {hint && <p className="settings-data-row-hint">{hint}</p>}
          {note && <p className="settings-data-row-hint">{note}</p>}
          {control}
          {children}
        </div>
      </div>
    );
  }
  return (
    <div className={rowClass}>
      {onOpen ? (
        <Pressable type="button" className="settings-data-row-open" onClick={onOpen}>
          {text}
          <ChevronRight size={20} className="settings-data-row-chevron" aria-hidden="true" />
        </Pressable>
      ) : (
        <div className="settings-data-row-head">
          {text}
          {control}
        </div>
      )}
      {children && <div className="settings-data-row-extra">{children}</div>}
    </div>
  );
}

/** A settings row's native list. A phone's input text is 16px or iOS zooms on focus (styles/input-font.css), larger
 *  than the row's name, so there the choice is drawn over the list at the row's size (styles/global.css). */
export function RowSelect(props: SelectHTMLAttributes<HTMLSelectElement>) {
  const list = useRef<HTMLSelectElement>(null);
  const [shown, setShown] = useState("");
  useLayoutEffect(() => setShown(list.current?.selectedOptions[0]?.text ?? ""), [props.value, props.children]);
  return (
    <span className="settings-row-select">
      <Select {...props} ref={list} />
      <span className="settings-row-select-shown phone-list-text" aria-hidden="true">{shown}</span>
    </span>
  );
}

/** The options of a settings row's list (`<RowSelect>`). For a setting kept on this device the list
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
