import type { SettingDef, SettingContext } from "../lib/settingsTypes";
import { useOption } from "./useOption";
import { Suspense, useState } from "react";
import { useT } from "../lib/i18n";
import { isEnterKey } from "../lib/keys";
import { Button, ChoiceCards, FieldError, RangeInput, Segmented, Switch, TextField } from "../components/ui";
import type { LucideIcon } from "lucide-react";
import { ChoiceOptions, DataRow, RowSelect } from "./DataRow";

// Registry defs keep canonical ENGLISH strings; every row translates at
// render time via useT() (gettext-style, lib/i18n.ts) — so the whole
// settings surface localizes without touching a single registry entry.

type RowProps = { def: SettingDef; ctx: SettingContext; titled?: boolean };

/** Whether a setting stays in this browser, so other devices keep their own. */
export function isOnThisDevice(def: SettingDef): boolean {
  if (def.onThisDevice !== undefined) return def.onThisDevice;
  if (def.type === "custom" || def.type === "action" || def.type === "page") return false;
  return !def.get && !def.set;
}

/** A choice from a list names 「this device」 in the list that opens (ChoiceOptions), so its card needs no heading for it. */
const namesDeviceInList = (def: SettingDef): boolean => def.namesDeviceInList ?? (def.type === "enum" && !def.control);

/** What a setting asks of its card's heading: true, it is kept here and only the heading can say so;
 *  false, it is not kept here; null, it says so itself and joins either kind of card. */
const headingMark = (def: SettingDef): boolean | null =>
  !isOnThisDevice(def) ? false : namesDeviceInList(def) || def.section === DEVICE_COPY_SECTION ? null : true;

/** The data page's card of what acts on this device's own copy: its heading names the device by itself. */
export const DEVICE_COPY_SECTION = "This device's copy";

/** The heading over a page's device-kept settings. */
const DEVICE_SECTION = "This device";

/** Settings search: the query's words all appear in the setting's label,
 *  description, section, options, keywords or tab name, in English or as
 *  shown (`tr`). */
export function settingMatches(def: SettingDef, query: string, tabLabel: string, tr: (s: string) => string): boolean {
  const texts = [def.label, def.description, def.hint, def.section, ...(def.says ?? []), isOnThisDevice(def) ? DEVICE_SECTION : undefined, tabLabel,
    ...(def.type === "enum" ? def.options.map((o) => o.label) : [])]
    .filter((x): x is string => !!x);
  return searchMatches(texts, query, tr, def.keywords);
}

/** Settings search: every word of the query is in one of `texts` (as written or as shown) or `keywords`. */
export function searchMatches(texts: readonly string[], query: string, tr: (s: string) => string, keywords: readonly string[] = []): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  const haystack = [...texts, ...texts.map(tr), ...keywords].join("\n").toLowerCase();
  return words.every((w) => haystack.includes(w));
}

/** The name and the explanations under it, the same for every value row. */
function useNames(def: SettingDef) {
  const t = useT();
  return { t, title: t(def.label), hint: def.description && t(def.description), note: def.hint && t(def.hint) };
}

function BoolRow({ def }: { def: Extract<SettingDef, { type: "boolean" }> }) {
  const [value, setValue] = useOption(def);
  const { t: _t, ...names } = useNames(def);
  return <DataRow {...names} action={<Switch on={value} label={names.title} onChange={setValue} />} />;
}

/** A range input with an icon at each end (small / large) in place of words. */
function Slider({ label, ends, min, max, step, value, onChange, valueText }: {
  label: string; ends: readonly [LucideIcon, LucideIcon]; min: number; max: number; step: number; value: number; onChange: (v: number) => void;
  /** The current value in words, for a screen reader. */
  valueText?: string;
}) {
  const [Low, High] = ends;
  return (
    <div className="settings-slider-line">
      <Low size={16} aria-hidden="true" className="settings-slider-end" />
      <RangeInput className="settings-slider" aria-label={label} aria-valuetext={valueText} min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))} />
      <High size={20} aria-hidden="true" className="settings-slider-end" />
    </div>
  );
}

function NumberRow({ def }: { def: Extract<SettingDef, { type: "number" }> }) {
  const [value, setValue] = useOption(def);
  const { t: _t, ...names } = useNames(def);
  if (def.control) {
    return <DataRow {...names} action={<Slider label={names.title} ends={def.control.slider} min={def.min ?? 0} max={def.max ?? 100}
      step={def.step ?? 1} value={value} onChange={setValue} />} />;
  }
  return (
    <DataRow {...names} action={(
      <>
        <TextField
          type="number"
          aria-label={names.title}
          className="settings-input settings-input--narrow"
          value={value}
          min={def.min}
          max={def.max}
          step={def.step ?? 1}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n)) setValue(n);
          }}
        />
        {def.unit && <span className="settings-unit">{def.unit}</span>}
      </>
    )} />
  );
}

function TextRow({ def, ctx }: { def: Extract<SettingDef, { type: "text" }>; ctx: SettingContext }) {
  const [persisted, setPersisted] = useOption(def);
  // Draft buffer so typing doesn't fire side effects on every keystroke when
  // an action button exists; without action, blur saves.
  const [draft, setDraft] = useState(persisted);
  const [running, setRunning] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const { t, ...names } = useNames(def);
  // With a button of its own to take effect, it is a step. Text typed there and not taken (refused, not yet saved) is
  // not the value in force: the step says which one is.
  const inForce = persisted || def.placeholder;
  return (
    <DataRow {...names} opens={!!def.action}>
    <div className="settings-row settings-row--input">
      <TextField
        className="settings-input"
        type={def.secret ? "password" : "text"}
        aria-label={t(def.label)}
        value={draft}
        placeholder={def.placeholder && t(def.placeholder)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => { if (!def.action) setPersisted(draft); }}
        onKeyDown={(e) => {
          if (isEnterKey(e) && def.action) {
            void runAction();
          }
        }}
      />
      {def.action && (
        <Button
          variant="primary"
          disabled={running}
          onClick={() => void runAction()}
        >
          {t(def.action.label)}
        </Button>
      )}
    </div>
    {actionError && <FieldError>{actionError}</FieldError>}
    {def.action && draft !== persisted && inForce && <p className="settings-hint">{t("In use: {value}", { value: inForce })}</p>}
    </DataRow>
  );

  async function runAction(): Promise<void> {
    if (!def.action) return;
    setRunning(true);
    setActionError(null);
    try {
      // Kept only once the button took it: a refused value is not the one in force.
      const refused = (await def.action.run(draft, ctx)) || null;
      if (refused === null) setPersisted(draft);
      setActionError(refused);
    } finally {
      setRunning(false);
    }
  }
}

function EnumRow({ def }: { def: Extract<SettingDef, { type: "enum" }> }) {
  const [value, setValue] = useOption(def);
  const { t, ...names } = useNames(def);
  const { control } = def;
  const options = def.options.map((o) => ({ value: o.value, label: t(o.label) }));
  if (control && ("swatches" in control || "cards" in control)) {
    return (
      <DataRow {...names}>
        <ChoiceCards label={names.title} value={value}
          options={options.map((o) => {
            if ("cards" in control) {
              const Icon = control.cards[o.value];
              return { ...o, sample: Icon && <Icon size={20} /> };
            }
            // Each half is drawn with the tokens of the theme it stands for.
            const halves = o.value === "system" ? ["light", "dark"] : [o.value, o.value];
            return { ...o, sample: <span className="settings-theme-sample">{halves.map((half, i) => <i key={i} data-theme={half} />)}</span> };
          })}
          onChange={setValue} />
      </DataRow>
    );
  }
  if (control && "segmented" in control) {
    return <DataRow {...names} action={<Segmented label={names.title} value={value} options={options} onChange={setValue} />} />;
  }
  if (control) {
    const index = Math.max(0, def.options.findIndex((o) => o.value === value));
    return <DataRow {...names} action={<Slider label={names.title} ends={control.slider} min={0} max={def.options.length - 1} step={1}
      value={index} valueText={options[index]!.label} onChange={(i) => setValue(def.options[i]!.value)} />} />;
  }
  return (
    <DataRow {...names} action={(
      <RowSelect className="settings-input" aria-label={names.title} value={value} onChange={(e) => setValue(e.target.value)}>
        <ChoiceOptions title={names.title} onThisDevice={isOnThisDevice(def)} options={options} />
      </RowSelect>
    )} />
  );
}

function ActionRow({ def, ctx }: { def: Extract<SettingDef, { type: "action" }>; ctx: SettingContext }) {
  const [runningIdx, setRunningIdx] = useState<number | null>(null);
  const t = useT();
  return (
    <div className="settings-row settings-row--actions">
      {def.buttons.map((b, i) => (
        <Button
          key={b.label}
          variant={b.variant === "ghost" ? "secondary" : "primary"}
          disabled={runningIdx !== null}
          onClick={async () => {
            setRunningIdx(i);
            try { await b.run(ctx); } finally { setRunningIdx(null); }
          }}
        >
          {b.icon}{t(b.label)}
        </Button>
      ))}
    </div>
  );
}

function PageRow({ def, ctx }: { def: Extract<SettingDef, { type: "page" }>; ctx: SettingContext }) {
  const { t: _t, ...names } = useNames(def);
  return <DataRow {...names} onOpen={() => ctx.openTab?.(def.page)} />;
}

function CustomRow({ def, ctx, titled }: { def: Extract<SettingDef, { type: "custom" }>; ctx: SettingContext; titled: boolean }) {
  const t = useT();
  const Component = def.component;
  // A widget draws its own rows; a label is a title above them, its description introduces them.
  // A module loads its settings widgets on demand (modules/README, boot budget).
  return (
    <>
      {titled && def.label && <h5 className="settings-row-title phone-list-text">{t(def.label)}</h5>}
      {def.description && <p className="settings-hint">{t(def.description)}</p>}
      <Suspense fallback={<p className="setting-note">{t("Loading…")}</p>}><Component ctx={ctx} /></Suspense>
      {def.hint && <p className="settings-hint">{t(def.hint)}</p>}
    </>
  );
}

export function SettingRow({ def, ctx, titled = false }: RowProps) {
  // `show` is evaluated synchronously; settings dependent on rapidly-changing
  // state should use a custom widget instead.
  if (def.show && !def.show(ctx)) return null;
  const inner = (() => {
    switch (def.type) {
      case "boolean": return <BoolRow def={def} />;
      case "number":  return <NumberRow def={def} />;
      case "text":    return <TextRow def={def} ctx={ctx} />;
      case "enum":    return <EnumRow def={def} />;
      case "action":  return <ActionRow def={def} ctx={ctx} />;
      case "page":    return <PageRow def={def} ctx={ctx} />;
      case "custom":  return <CustomRow def={def} ctx={ctx} titled={titled} />;
    }
  })();
  // The wrapper names the setting so a search result on the phone can scroll to it.
  return (
    <div className={def.danger ? "settings-setting settings-setting--danger" : "settings-setting"} data-setting-id={def.id}>
      {inner}
    </div>
  );
}

/** A page's settings as cards, one per subject, in registry order: the order says what is
 *  used often. A subject is a `section`; a card whose heading must say 「This device」 (headingMark)
 *  holds no setting that is not kept here. What deletes or replaces something closes the page.
 *  A `frame` widget draws its own boxes, so no card goes around it; a setting that changes the
 *  preview's picture as it is moved (`inPreview`) shares the preview's box. */
export function TabBody({ settings, ctx }: { settings: SettingDef[]; ctx: SettingContext }) {
  const t = useT();
  const shown = settings.filter((s) => !s.show || s.show(ctx));
  const held = shown.some((s) => s.type === "custom" && s.frame === "preview") ? shown.filter((s) => s.inPreview) : [];
  type Group = { key: string; device: boolean | null; frame?: "preview" | "own"; defs: SettingDef[] };
  const groups: Group[] = [];
  const rank = (s: SettingDef) => s.danger ? 2 : s.lowOnPhone && ctx.phone ? 1 : 0;
  for (const def of [...shown].sort((a, b) => rank(a) - rank(b))) {
    if (held.includes(def)) continue;
    const frame = def.type === "custom" ? def.frame : undefined;
    const mark = headingMark(def);
    const key = frame ? def.id : def.section ?? "";
    const fits = (g: Group) => !g.frame && g.key === key && (g.device === null || mark === null || g.device === mark);
    const last = groups[groups.length - 1];
    // A named subject is one card wherever its rows are listed; an unnamed row, or one that
    // deletes something, only joins the card just before it, so it keeps its place.
    const group = frame ? undefined : def.section && !def.danger ? groups.find(fits) : last && fits(last) ? last : undefined;
    if (group) {
      group.device ??= mark;
      group.defs.push(def);
    } else {
      groups.push({ key, device: mark, frame, defs: [def] });
    }
  }
  const headingOf = (section: string | undefined, device: boolean) => {
    const parts = [section, device ? DEVICE_SECTION : undefined].filter((x): x is string => !!x);
    return parts.length > 0 && <h4 className="settings-section-title phone-small-label">{parts.map((part) => t(part)).join(" · ")}</h4>;
  };
  const rowsOf = (defs: SettingDef[]) => defs.map((def) => <SettingRow key={def.id} def={def} ctx={ctx} titled={def.label !== def.section} />);
  return (
    <>
      {groups.map(({ device, frame, defs }) => {
        const first = defs[0]!;
        // The preview sticks to the top of the page, so it is not wrapped in a section it could not leave.
        if (frame === "preview") {
          return (
            <div key={first.id} className="settings-preview">
              {held.length === 0 ? rowsOf(defs) : (
                <>
                  {headingOf(held[0]!.section, held.some((d) => headingMark(d) === true))}
                  <div className="settings-card">{rowsOf([...defs, ...held])}</div>
                </>
              )}
            </div>
          );
        }
        return (
          <section key={first.id} className="settings-section">
            {!frame && headingOf(first.section, device === true)}
            {frame ? rowsOf(defs) : <div className="settings-card">{rowsOf(defs)}</div>}
          </section>
        );
      })}
    </>
  );
}
