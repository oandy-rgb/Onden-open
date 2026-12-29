// The bar above the site: which page, how wide, which home page style, the look, the publish
// button and what it says about saving. Every choice is one of the site's own (@onden/site): a
// page style is a set of picks for the two home boxes, the look is 配色.
import { useState } from "react";
import { HOME_PRESETS, HOME_PRESET_IDS, SCHEME_LABELS, STYLE_PRESETS, type HomePresetId, type SiteStyle } from "@onden/site";
import { Button, Link, Popover, Segmented, Select, Switch, usePopover } from "../../../components/ui";
import { useT } from "../../../lib/i18n";
import { displayTitle } from "../../../lib/noteLabel";
import StyleChoices from "../studio/StyleChoices";
import SiteLookChoices from "./SiteLookChoices";
import SiteViewChoices, { type ViewChoices } from "./SiteViewChoices";
import type { AppLook } from "@onden/site/appLook";
import { copyUrl } from "../copyUrl";
import type { SitePage } from "../SiteRender";
import { presetWord } from "./siteWords";

export type PageKind = SitePage["kind"];
/** The preview widths: 電腦 draws at the screen's width, the others at a fixed one. */
export const WIDTHS = [{ id: "desktop", px: null }, { id: "tablet", px: 768 }, { id: "phone", px: 390 }] as const;
export type WidthId = (typeof WIDTHS)[number]["id"];

export type SetupBarProps = {
  page: PageKind;
  onPage: (page: PageKind) => void;
  width: WidthId;
  onWidth: (width: WidthId) => void;
  preset: HomePresetId | null;
  onPreset: (preset: HomePresetId) => void;
  look: SiteStyle;
  onLook: (look: SiteStyle) => void;
  /** The colours and note font the site wears. */
  appLook: AppLook;
  onAppLook: (look: AppLook) => void;
  views: ViewChoices;
  onViews: (views: ViewChoices) => void;
  readerOnly: boolean;
  onReaderOnly: (on: boolean) => void;
  saveText: string | undefined;
  saveStatus: string;
  onRetry: () => void;
  online: boolean;
  publishing: boolean;
  publishLoading: boolean;
  publishUrl: string | null;
  onPublish: () => void;
  /** The old free-form home page is the one drawn: the style select says so until a style is chosen. */
  legacyDrawn: boolean;
  /** Note and tag pages are previewed on a note / a tag of the owner's: a choice among them. */
  sample?: { label: string; value: string; options: Array<{ id: string; title: string }>; onChange: (id: string) => void };
};

/** The site is drawn like the app, so its light or dark is all there is to choose; a site that
 *  still shows the old free-form home page also chooses that page's temperament and accent. */
type LookProps = { look: SiteStyle; onLook: (look: SiteStyle) => void; appLook: AppLook; onAppLook: (look: AppLook) => void; views: ViewChoices; onViews: (views: ViewChoices) => void };

/** What 「外觀」 holds: the site's colours and font, its light or dark, and how lists and slides look. */
export function LookChoices({ look, onLook, appLook, onAppLook, views, onViews, oldHomePage }: LookProps & { oldHomePage: boolean }) {
  return (
    <>
      <SiteLookChoices value={appLook} onChange={onAppLook} />
      <StyleChoices value={look} onChange={onLook} schemeOnly={!oldHomePage} />
      <SiteViewChoices site={appLook} value={views} onChange={onViews} />
    </>
  );
}

function LookButton(props: LookProps & { oldHomePage: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const pop = usePopover<HTMLButtonElement>({ open, onClose: () => setOpen(false), placement: "bottom-start" });
  return (
    <>
      <Button ref={pop.anchor} size="sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {t("Look")}: {lookName(props.look, props.oldHomePage)}
      </Button>
      {open && (
        <Popover popover={pop} label={t("Look")} className="ss-style-pop">
          <LookChoices {...props} />
        </Popover>
      )}
    </>
  );
}

export function lookName(look: SiteStyle, oldHomePage: boolean): string {
  return oldHomePage ? STYLE_PRESETS[look.preset].label : SCHEME_LABELS[look.scheme];
}

/** The choices the computer's bar and the phone's rows (PhoneSetupBar) both offer, in one order. */
export function useSetupOptions() {
  const t = useT();
  const pages: Array<{ value: PageKind; label: string }> = [{ value: "home", label: t("Home page") }, { value: "note", label: t("Note page") }, { value: "tag", label: t("Tag page") }];
  const widthLabels: Record<WidthId, string> = { desktop: t("Desktop"), tablet: t("Tablet"), phone: t("Mobile") };
  return { pages, widths: WIDTHS.map(({ id }) => ({ value: id, label: widthLabels[id] })) };
}

export function PresetSelect({ preset, legacyDrawn, onPreset }: Pick<SetupBarProps, "preset" | "legacyDrawn" | "onPreset">) {
  const t = useT();
  return (
    <Select value={legacyDrawn ? "legacy" : preset ?? "simple"} onChange={(e) => { if (e.target.value !== "legacy") onPreset(e.target.value as HomePresetId); }}>
      {legacyDrawn && <option value="legacy" disabled>{t("Old free-form page")}</option>}
      {HOME_PRESET_IDS.map((id) => <option key={id} value={id}>{presetWord(HOME_PRESETS[id].label)}</option>)}
    </Select>
  );
}

export function SampleSelect({ sample }: { sample: NonNullable<SetupBarProps["sample"]> }) {
  return (
    <Select value={sample.value} aria-label={sample.label} onChange={(e) => sample.onChange(e.target.value)}>
      {sample.options.map((o) => <option key={o.id} value={o.id}>{displayTitle(o.title)}</option>)}
    </Select>
  );
}

export function SaveStatus({ saveText, saveStatus, onRetry }: Pick<SetupBarProps, "saveText" | "saveStatus" | "onRetry">) {
  const t = useT();
  if (!saveText) return null;
  return (
    <span className="ss-save" data-status={saveStatus} role="status" aria-live="polite">
      {saveText}
      {saveStatus === "error" && <Button size="sm" variant="ghost" onClick={onRetry}>{t("Retry saving")}</Button>}
    </span>
  );
}

export function PublishButton({ online, publishing, publishLoading, onPublish }: Pick<SetupBarProps, "online" | "publishing" | "publishLoading" | "onPublish">) {
  const t = useT();
  return (
    <Button variant="primary" className="pub-publish-button" disabled={!online || publishing || publishLoading} onClick={onPublish}>
      {publishing ? t("Publishing…") : publishLoading ? "…" : t("Publish")}
    </Button>
  );
}

export default function SetupBar(p: SetupBarProps) {
  const t = useT();
  const { pages, widths } = useSetupOptions();
  return (
    <header className="ss-bar">
      <Segmented label={t("Page")} value={p.page} options={pages} onChange={p.onPage} />
      {p.sample && (
        <label className="ss-bar__group">
          <span className="ss-bar__label">{p.sample.label}</span>
          <SampleSelect sample={p.sample} />
        </label>
      )}
      <Segmented label={t("Width")} value={p.width} options={widths} onChange={p.onWidth} />
      <label className="ss-bar__group">
        <span className="ss-bar__label">{t("Home page style")}</span>
        <PresetSelect preset={p.preset} legacyDrawn={p.legacyDrawn} onPreset={p.onPreset} />
      </label>
      <LookButton look={p.look} onLook={p.onLook} appLook={p.appLook} onAppLook={p.onAppLook} views={p.views} onViews={p.onViews} oldHomePage={p.legacyDrawn} />
      <div className="ss-bar__group">
        <Switch on={p.readerOnly} label={t("Show only what readers see")} onChange={p.onReaderOnly} />
        <span className="ss-bar__label">{t("Show only what readers see")}</span>
      </div>
      <div className="ss-bar__group ss-bar__push">
        <SaveStatus {...p} />
        <PublishButton {...p} />
        {p.publishUrl && (
          <>
            <Link className="ui-btn ui-btn--secondary" href={p.publishUrl} target="_blank" rel="noreferrer">{t("Open the site")}</Link>
            <Button onClick={() => copyUrl(p.publishUrl!)}>{t("Copy link")}</Button>
          </>
        )}
      </div>
    </header>
  );
}
