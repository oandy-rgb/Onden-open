// Settings › AI › 「在外部 App 開始」: the spaces whose notes offer it, and how each one opens. Each person's own
// (lib/startElsewherePref), so members see it too, and it works with no connection.

import { useFieldDraft } from "../../hooks/useFieldDraft";
import { onEnter } from "../../lib/keys";
import { useT } from "../../lib/i18n";
import { spaceLabel, useSpaces, type Space } from "../../lib/spaces";
import { START_WAYS, wayOf } from "../../lib/startElsewhere";
import { settingFor, startElsewherePref, useStartSettings, withSetting, type StartSetting } from "../../lib/startElsewherePref";
import type { SettingContext } from "../../lib/settingsTypes";
import { FieldError, TextField } from "../../components/ui";
import { DataRow, RowSelect } from "../DataRow";
import "./ai.css";
import "./strings";

export default function StartElsewhereSettings({ ctx }: { ctx: SettingContext }) {
  const t = useT();
  const { spaces } = useSpaces(ctx.online);
  const all = useStartSettings();
  const set = (spaceId: string, setting: StartSetting | null) =>
    startElsewherePref.store.save(withSetting(startElsewherePref.store.get().value, spaceId, setting));
  const wayNow = (spaceId: string) => settingFor(startElsewherePref.store.get().value, spaceId)?.way;
  const mine = spaces.filter((space) => space.permission !== null);

  return (
    <section className="settings-section ai-start-elsewhere" aria-label={t("Start in another app")}>
      <h3 className="settings-section-title phone-small-label">{t("Start in another app")}</h3>
      <p className="setting-note">{t("Notes of a space with a way of opening get “Start in another app” in their menu.")}</p>
      {mine.map((space) => (
        <SpaceWay key={space.id} space={space} stored={settingFor(all, space.id)} onSet={(setting) => set(space.id, setting)} wayNow={() => wayNow(space.id)} />
      ))}
    </section>
  );
}

function SpaceWay({ space, stored, onSet, wayNow }: { space: Space; stored: StartSetting | null; onSet: (setting: StartSetting | null) => void; wayNow: () => string | undefined }) {
  const t = useT();
  const name = spaceLabel(space);
  const way = wayOf(stored?.way);
  const box = way?.box;
  // Saved on leaving the box (or the page), for the way it was typed for. A value that cannot be used stays in the box
  // unsaved; one typed for a way that another device has changed since is dropped with its box.
  const field = useFieldDraft({
    target: stored?.way,
    targetKey: `${space.id}:${stored?.way ?? ""}`,
    committed: stored?.value ?? "",
    commit: (typedFor, text) => {
      if (!typedFor || typedFor !== wayNow()) return;
      const value = text.trim();
      if (value !== "" && wayOf(typedFor)?.problem(value)) return Promise.reject(new Error("unusable value"));
      onSet({ way: typedFor, value });
    },
  });
  const typed = field.text.trim();
  const problem = typed === "" ? null : way?.problem(typed) ?? null;
  return (
    <>
      <DataRow title={name} action={
        <RowSelect aria-label={name} value={stored?.way ?? ""}
          onChange={(event) => { field.discard(); onSet(event.target.value ? { way: event.target.value, value: "" } : null); }}>
          <option value="">{t("Not offered")}</option>
          {Object.entries(START_WAYS).map(([id, one]) => <option key={id} value={id}>{one.name()}</option>)}
          {stored && !way && <option value={stored.way}>{t("Set by a newer version")}</option>}
        </RowSelect>
      } />
      {box && (
        <>
          <TextField className="ui-text-field" value={field.text} maxLength={box.max} autoCapitalize="none" autoCorrect="off" spellCheck={false}
            aria-label={box.label(name)} aria-invalid={!!problem} placeholder={box.placeholder()}
            onChange={(event) => field.edit(event.target.value)} onBlur={() => { void field.flush(); }}
            onKeyDown={onEnter(() => { void field.flush(); })} />
          {box.note && <p className="setting-note">{box.note()}</p>}
          {problem && <FieldError>{problem}</FieldError>}
        </>
      )}
    </>
  );
}
