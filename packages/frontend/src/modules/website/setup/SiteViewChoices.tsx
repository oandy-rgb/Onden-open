// The choices that each change one thing only: the colours of the slides (design.slides_colors,
// else the site's) and where note lists show their dates (design.list_date, else beside the
// title). Only what the owner changed is stored, so the rest keeps following.
import { useState } from "react";
import { LIST_DATES, inherit, type AppSeed, type ListDate } from "@onden/site";
import { Pressable } from "../../../components/ui";
import { useT } from "../../../lib/i18n";
import { ColorSeedPicker } from "../../../settings/AppColorsSetting";
import "../studio/StyleChoices.css";

export type ViewChoices = { slides_colors?: Partial<AppSeed>; list_date?: Exclude<ListDate, "same"> };

const DATE_LABELS: Record<ListDate, string> = { same: "Same line", below: "Next line", hidden: "Do not show" };

type Props = { site: AppSeed; value: ViewChoices; onChange: (value: ViewChoices) => void };

export default function SiteViewChoices({ site, value, onChange }: Props) {
  const t = useT();
  const { slides_colors: own, list_date: date = "same" } = value;
  // 「Own colours」 shows the pickers; nothing is stored until a colour is actually picked.
  const [picking, setPicking] = useState(false);
  const custom = !!own || picking;
  const siteSeed = { accent: site.accent, paper: site.paper };
  const shown = inherit(siteSeed, own);
  const choose = (next: AppSeed) => {
    const changed: Partial<AppSeed> = { ...own };
    for (const key of ["accent", "paper"] as const) if (next[key] !== shown[key]) changed[key] = next[key];
    onChange({ ...value, slides_colors: Object.keys(changed).length > 0 ? changed : undefined });
  };
  return (
    <div className="sc">
      <section className="sc-group">
        <h3 className="sc-title">{t("Slide colours")}</h3>
        <div className="sc-schemes sc-schemes--two" role="group" aria-label={t("Slide colours")}>
          <Pressable className="sc-scheme" aria-pressed={!custom} onClick={() => { setPicking(false); onChange({ ...value, slides_colors: undefined }); }}>
            {t("Follow the website")}
          </Pressable>
          <Pressable className="sc-scheme" aria-pressed={custom} onClick={() => setPicking(true)}>{t("Own colours")}</Pressable>
        </div>
        {custom && <div className="app-colors ss-look__slides"><ColorSeedPicker seed={shown} onChoose={choose} /></div>}
      </section>
      <section className="sc-group">
        <h3 className="sc-title">{t("Dates in lists")}</h3>
        <div className="sc-schemes" role="group" aria-label={t("Dates in lists")}>
          {LIST_DATES.map((choice) => (
            <Pressable
              key={choice} className="sc-scheme" aria-pressed={date === choice}
              onClick={() => onChange({ ...value, list_date: choice === "same" ? undefined : choice })}
            >{t(DATE_LABELS[choice])}</Pressable>
          ))}
        </div>
      </section>
    </div>
  );
}
