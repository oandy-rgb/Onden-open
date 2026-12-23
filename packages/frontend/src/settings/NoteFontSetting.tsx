import { Select } from "../components/ui";
import { useT } from "../lib/i18n";
import { DataRow } from "./DataRow";
import { noteFontOptions } from "./NoteFontCards";
import { useNoteFont, type NoteFontChoice } from "./useNoteFont";

// Settings › Notes › 字體 (the registry entry `note.font`; loaded when the page opens): one
// short choice, since the preview above it shows the face.
export default function NoteFontSetting() {
  const t = useT();
  const font = useNoteFont();
  return (
    <DataRow title={t("Font")} action={(
      <Select className="settings-input" aria-label={t("Font")} value={font.value}
        onChange={(e) => { const v = e.target.value as NoteFontChoice["value"]; if (v !== "custom" && v !== "system") font.pick(v); }}>
        {noteFontOptions(font, t).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
    )} />
  );
}
