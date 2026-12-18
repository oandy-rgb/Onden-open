import { useT } from "../../lib/i18n";
import { spaceLabel } from "../../lib/spaces";
import { PermissionControl, type Standing } from "../ai";
import type { RosterSpace } from "./roster";

/** The "which spaces, and what may they do there" fieldset of the add-a-person
 *  and add-an-AI-role forms: one permission control per shared space. `name` is
 *  who it is for, as the controls say it. */
export function SpaceStandingList({ legend, name, spaces, standing, busy, onChange }: {
  legend: string;
  name: string;
  spaces: readonly RosterSpace[];
  standing: Record<string, Standing>;
  busy: boolean;
  onChange: (standing: Record<string, Standing>) => void;
}) {
  const t = useT();
  return (
    <fieldset className="member-add-spaces">
      <legend>{legend}</legend>
      {spaces.length === 0 ? <p className="member-hint">{t("There are no shared spaces yet. Create one with “New space” first.")}</p> : (
        <ul className="member-spaces">
          {spaces.map((space) => (
            <li key={space.id}>
              <span className="member-space-name">{spaceLabel(space)}</span>
              <PermissionControl label={t("{name} in {space}", { name, space: spaceLabel(space) })}
                name={name} leave="skip" value={standing[space.id] ?? "none"} busy={busy} onChange={(next) => onChange({ ...standing, [space.id]: next })} />
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
