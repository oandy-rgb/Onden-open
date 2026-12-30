// The website screen's choices on a phone (#3845): one row with the page's name, the preview width,
// 「⋯」 and 「發布」, a second row choosing the page. Everything used less often is in the 「⋯」 sheet.
// The computer's bar is SetupBar; both take the same props and draw the same choices.
import { useState } from "react";
import { Ellipsis } from "lucide-react";
import { PhonePageHead } from "../../../components/phone";
import { Button, Link, Select, Sheet, SheetHeader, Switch, Tab, TabList } from "../../../components/ui";
import { VIEW_TAB_LIST, viewTabClass } from "../../../components/viewTabs";
import { useT } from "../../../lib/i18n";
import { copyUrl } from "../copyUrl";
import AdvancedSection from "./AdvancedSection";
import { LookChoices, PresetSelect, PublishButton, SampleSelect, SaveStatus, lookName, useSetupOptions, type SetupBarProps, type WidthId } from "./SetupBar";

type Props = SetupBarProps & { css: string; onCss: (css: string) => void; onOpenLegacy: () => void };

export default function PhoneSetupBar(p: Props) {
  const t = useT();
  const { pages, widths } = useSetupOptions();
  const [more, setMore] = useState(false);
  const close = () => setMore(false);
  // 「Saved」 is not worth a row of its own; it is in the 「⋯」 sheet. What is still on its way or failed is.
  const unsettled = p.saveStatus !== "idle" && p.saveStatus !== "accepted";
  return (
    <>
      <PhonePageHead
        title={t("Website")}
        note={
          <Select className="ss-phone__width" aria-label={t("Width")} value={p.width} onChange={(e) => p.onWidth(e.target.value as WidthId)}>
            {widths.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
          </Select>
        }
        actions={[{ id: "website-options", label: p.readerOnly ? t("Website options (showing what readers see)") : t("Website options"), Icon: Ellipsis, onSelect: () => setMore(true), marked: p.readerOnly }]}
        primary={<PublishButton {...p} />}
      />
      <div className="ss-phone__pages">
        <TabList className={VIEW_TAB_LIST} label={t("Page")}>
          {pages.map(({ value, label }) => (
            <Tab key={value} selected={p.page === value} tapTarget={false}
              className={viewTabClass(p.page === value)} onClick={() => p.onPage(value)}>{label}</Tab>
          ))}
        </TabList>
        {p.sample && <SampleSelect sample={p.sample} />}
      </div>
      {(unsettled || p.publishUrl) && (
        <div className="ss-phone__status">
          {unsettled && <SaveStatus {...p} />}
          {p.publishUrl && <Link className="ss-phone__link" href={p.publishUrl} target="_blank" rel="noreferrer">{t("Open the site")}</Link>}
        </div>
      )}
      {more && (
        <Sheet label={t("Website options")} cardClassName="ss-phone__card" initialFocus="dialog" onClose={close}>
          <SheetHeader title={t("Website options")} onClose={close} />
          <div className="ss-phone__options">
            <SaveStatus {...p} />
            <label className="ss-phone__row">
              <span>{t("Home page style")}</span>
              <PresetSelect preset={p.preset} legacyDrawn={p.legacyDrawn} onPreset={p.onPreset} />
            </label>
            <details className="ss-phone__look">
              <summary>{t("Look")}: {lookName(p.look, p.legacyDrawn)}</summary>
              <LookChoices look={p.look} onLook={p.onLook} appLook={p.appLook} onAppLook={p.onAppLook} views={p.views} onViews={p.onViews} oldHomePage={p.legacyDrawn} />
            </details>
            <div className="ss-phone__row">
              <span>{t("Show only what readers see")}</span>
              <Switch on={p.readerOnly} label={t("Show only what readers see")} onChange={p.onReaderOnly} />
            </div>
            <AdvancedSection css={p.css} onCss={p.onCss} onOpenLegacy={p.onOpenLegacy} onOpenSettings={close} />
            {p.publishUrl && <Button onClick={() => copyUrl(p.publishUrl!)}>{t("Copy link")}</Button>}
          </div>
        </Sheet>
      )}
    </>
  );
}
