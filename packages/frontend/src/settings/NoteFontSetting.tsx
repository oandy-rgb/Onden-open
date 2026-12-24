import { Select } from "../components/ui";
import { useT } from "../lib/i18n";
import { ChoiceOptions, DataRow } from "./DataRow";
import { noteFontOptions } from "./NoteFontCards";
import { useNoteFont, type NoteFontChoice } from "./useNoteFont";

// Settings › Notes › 字體 (the registry entry `note.font`; loaded when the page opens): one
// short choice, since the preview above it shows the face.
export default function NoteFontSetting() {
  const t = useT();
  const font = useNoteFont();
  const options = noteFontOptions(font, t);
  return (
    <DataRow title={t("Font")} action={(
      <Select className="settings-input" aria-label={t("Font")} value={font.value}
        onChange={(e) => { const v = e.target.value as NoteFontChoice["value"]; if (v !== "custom" && v !== "system") font.pick(v); }}>
        {/* A font from this computer is the account's, so it is listed outside the 「this device only」 group. */}
        <ChoiceOptions title={t("Font")} onThisDevice options={options.filter((o) => o.value !== "custom")} />
        <ChoiceOptions title={t("Font")} onThisDevice={false} options={options.filter((o) => o.value === "custom")} />
      </Select>
    )} />
  );
}
