import { useT } from "../../lib/i18n";
import { Popover, Pressable, type PopoverState } from "../ui";
import type { AddViewSource } from "./useAddView";
import "./AddViewPanel.css";

// The panel behind 「＋」 in the tab row: the ways of seeing the page that it can be given. What is listed and what
// choosing does is `AddViewSource` (useAddView).

type Props = {
  popover: PopoverState<HTMLElement>;
  source: AddViewSource;
  onClose: () => void;
};

export default function AddViewPanel({ popover, source, onClose }: Props) {
  const t = useT();
  return (
    <Popover popover={popover} className="cv-add-view-panel" label={t("Add a view")}>
      <ul className="cv-add-view-list">
        {source.choices.map((option) => (
          <li key={option.layout}>
            <Pressable type="button" className="cv-add-view-option" disabled={source.busy} onClick={() => { onClose(); void source.add(option); }}>
              <option.Icon size={16} aria-hidden="true" />{t(option.title)}
              {option.present && <span className="cv-add-view-have">{t("Already here")}</span>}
            </Pressable>
          </li>
        ))}
      </ul>
    </Popover>
  );
}
