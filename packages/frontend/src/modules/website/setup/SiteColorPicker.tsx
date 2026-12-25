// The two colour pickers for a site's own colours: a pair whose text would not read is not taken, as in Settings.
import { useState } from "react";
import type { AppSeed } from "@onden/site/appLook";
import { appTokens, textReads } from "@onden/site/palette";
import { FieldError } from "../../../components/ui";
import { useT } from "../../../lib/i18n";
import { ColorSeedPicker } from "../../../settings/AppColorsSetting";

export default function SiteColorPicker({ seed, onChoose }: { seed: AppSeed; onChoose: (seed: AppSeed) => void }) {
  const t = useT();
  const [refused, setRefused] = useState(false);
  const choose = (next: AppSeed) => {
    const reads = textReads(appTokens(next.accent, next.paper, "light"));
    setRefused(!reads);
    if (reads) onChoose(next);
  };
  return (
    <>
      <ColorSeedPicker seed={seed} onChoose={choose} />
      {refused && <FieldError>{t("These colours couldn't be applied.")}</FieldError>}
    </>
  );
}
