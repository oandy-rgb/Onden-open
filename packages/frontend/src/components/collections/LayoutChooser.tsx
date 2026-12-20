import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { FieldDef } from "@onden/contract";
import { useT } from "../../lib/i18n";
import { paramOptions } from "./paramOptions";
import { missingFieldHint, type LayoutChoice, type LayoutParam } from "./layoutChoices";
import { Pressable, Select } from "../ui";
import "./LayoutChooser.css";

// The one place a view's layout is chosen: the list of layouts, then (for a
// calendar, board or cards) the one field it needs. Both 「＋」 (a new view)
// and 「⚙」 (changing the open view's layout) show this and store the answer
// with `placementChanges` (./layoutChoices), so the two cannot ask different questions.

type Props = {
  choices: LayoutChoice[];
  /** The fields of the page's tag, or the ones its sub-notes share. */
  fields: FieldDef[];
  /** What the fields belong to: a tag's page names the tag, a note's names its sub-notes. */
  ownerKind: "tag" | "node";
  busy: boolean;
  /** The label of the button that takes the field. */
  submitLabel: string;
  /** Open on this layout's field question instead of the list. */
  initial?: LayoutChoice;
  /** The field step's way back; without it, back returns to the list. */
  onBack?: () => void;
  /** The layout and the field chosen for it ("" when it takes none or is automatic). */
  onChoose: (choice: LayoutChoice, field: string) => void;
  /** A tag's fields can be edited here (the person may change the tag). */
  onEditFields?: () => void;
  /** A board with nothing to split by can be given one right here: adds a 「狀態」 select field to the tag and returns its
   *  name (null: it was not added, and the writer said why). Only a tag's page has it. */
  onAddStatusField?: () => Promise<string | null>;
};

export default function LayoutChooser({ choices, fields, ownerKind, busy, submitLabel, initial, onBack, onChoose, onEditFields, onAddStatusField }: Props) {
  const t = useT();
  const options = (param: LayoutParam) =>
    paramOptions(param, fields).map((o) => (o.builtIn ? { ...o, label: t(o.label) } : o));
  const start = (next: LayoutChoice) => (next.param?.optional ? "" : options(next.param!)[0]?.key ?? "");
  const [choice, setChoice] = useState<LayoutChoice | null>(initial ?? null);
  const [field, setField] = useState(initial?.param ? start(initial) : "");

  // Choosing from the list only asks when there is no answer to give: a calendar with a date to use, cards that
  // pick their own cover and a board with a select field already have one, so the view is made at once and the
  // field is changed later in the view's settings.
  function pick(next: LayoutChoice) {
    const first = next.param && !next.present ? start(next) : "";
    if (!next.param || next.present || first || next.param.optional) { onChoose(next, first); return; }
    setChoice(next);
    setField(first);
  }
  const addStatusField = async () => {
    const name = await onAddStatusField?.();
    if (name && choice) onChoose(choice, name);
  };

  if (!choice) {
    return (
      <ul className="cv-add-view-list">
        {choices.map((option) => (
          <li key={option.layout}>
            <Pressable type="button" className="cv-add-view-option" disabled={busy} onClick={() => pick(option)}>
              <option.Icon size={15} aria-hidden="true" />{t(option.title)}
              {option.present && <span className="cv-add-view-have">{t("Already here")}</span>}
            </Pressable>
          </li>
        ))}
      </ul>
    );
  }
  const param = choice.param!;
  const choiceOptions = options(param);
  const hint = fields.some((f) => param.types.includes(f.type)) ? null : missingFieldHint(param, ownerKind);
  return (
    <form className="cv-add-view-form" onSubmit={(event) => { event.preventDefault(); onChoose(choice, field); }}>
      <Pressable type="button" className="cv-add-view-back" onClick={() => (onBack ? onBack() : setChoice(null))} aria-label={t("Back")}>
        <ArrowLeft size={16} aria-hidden="true" /><choice.Icon size={16} aria-hidden="true" />{t(choice.title)}
      </Pressable>
      {hint && <p className="cv-add-view-note" role="note">{t(hint)}</p>}
      {choiceOptions.length === 0 && !param.optional ? (
        <>
          {onAddStatusField && param.key === "group_by" && (
            <Pressable type="button" className="cv-add-view-create" disabled={busy} onClick={() => void addStatusField()}>{t("Add a “Status” field")}</Pressable>
          )}
          {onEditFields && <Pressable type="button" className="cv-add-view-back" onClick={onEditFields}>{t("Edit fields")}</Pressable>}
        </>
      ) : (
        <>
          <label className="cv-add-view-field">
            <span>{t(param.label)}</span>
            <Select value={field} onChange={(event) => setField(event.target.value)}>
              {param.optional && <option value="">{t("(automatic)")}</option>}
              {choiceOptions.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
            </Select>
          </label>
          <Pressable type="submit" className="cv-add-view-create" disabled={busy || (!field && !param.optional)}>{submitLabel}</Pressable>
        </>
      )}
    </form>
  );
}
