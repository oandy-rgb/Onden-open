// The site's colours and note font, chosen for the site itself (design.app_look). Until the
// owner chooses, the site wears what its first publish brought from the publisher's app.
import type { AppLook } from "@onden/site/appLook";
import { ChoiceCards } from "../../../components/ui";
import { useT } from "../../../lib/i18n";
import { NOTE_FONT_STACKS, NOTE_FONTS } from "../../../lib/fontStacks";
import { NOTE_FONT_LABELS } from "../../../settings/NoteFontCards";
import SiteColorPicker from "./SiteColorPicker";

export default function SiteLookChoices({ value, onChange }: { value: AppLook; onChange: (value: AppLook) => void }) {
  const t = useT();
  return (
    <div className="ss-look">
      <div className="app-colors"><SiteColorPicker seed={value} onChoose={(seed) => onChange({ ...value, ...seed })} /></div>
      <ChoiceCards
        label={t("Font")} value={value.font} onChange={(font) => onChange({ ...value, font })}
        options={NOTE_FONTS.map((font) => ({ value: font, label: t(NOTE_FONT_LABELS[font]), sample: "永 Ag", sampleFont: NOTE_FONT_STACKS[font] }))}
      />
    </div>
  );
}
