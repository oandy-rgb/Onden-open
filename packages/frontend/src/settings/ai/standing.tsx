import { useCallback, useState } from "react";

import { addToast } from "../../lib/appStore";
import { aiRoleWriter, writeErrors } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { refreshSpaces, spaceLabel, type Space } from "../../lib/spaces";
import { spaceApi } from "../../lib/spaceApi";
import { confirmDialog } from "../../components/ConfirmDialog";
import PermissionControl, { useStandingLabel, type Standing } from "./PermissionControl";
import "./strings";

// The ONE write path for where a person or an AI stands in a space (不在 / 可看 / 可編輯). 「空間與成員」 (people in a space) and 「設定 › AI」 (spaces of an AI) both draw
// it, so neither rewrites the write, the 復原 toast or the confirmation:
//   const standing = useStandingWriter({ previousOf, reload });   standing.change(person, space, "view")
//   <StandingCell person space value busy onChange />              one space's line for one AI

/** Applies a standing and says so with a 復原; the undo is itself not offered another. `previousOf` is what
 *  the caller's picture says the standing was before (for the toast and the undo). */
export function useStandingWriter({ previousOf, reload }: {
  previousOf: (personId: string, space: Space) => Standing;
  reload: () => void | Promise<void>;
}) {
  const t = useT();
  const standingLabel = useStandingLabel();
  const [busyCell, setBusyCell] = useState<string | null>(null);
  const change = useCallback(async (person: { id: string; name: string; ai?: boolean; type?: string }, space: Space, next: Standing, undoable = true): Promise<void> => {
    const previous = previousOf(person.id, space);
    setBusyCell(`${person.id}:${space.id}`);
    let saved = false;
    // 直接寫 is the AI page's choice; the rest, 「建議」 coming back from it included, is the membership itself.
    const write = next === "direct" ? () => aiRoleWriter.setSpaceWrite(person.id, space.id, "apply")
      : () => spaceApi.setMember(space.id, person.id, next === "none" ? null : next,
        // An AI's 「建議」 says so: the membership keeps its way of writing unless told.
        next === "edit" && (person.ai ?? person.type === "agent") ? "suggest" : undefined);
    // Widening to 直接寫 is a person's choice, told what it means; 復原 puts back what they had, without asking again.
    if (next === "direct" && undoable && !(await confirmDialog(
      t("Let {name} write directly in “{space}”? Its changes take effect when saved, without waiting for you. Each one can be undone from the history.", { name: person.name, space: spaceLabel(space) }),
      { confirmLabel: t("Let it write directly") }))) { setBusyCell(null); return; }
    try { await write(); await refreshSpaces(); saved = true; }
    catch (error) { writeErrors.report(error, addToast); }
    finally { setBusyCell(null); }
    await reload();
    if (!saved || !undoable) return;
    const where = spaceLabel(space);
    const message = next === "none" ? t("{name} was moved out of {space}", { name: person.name, space: where })
      : previous === "none" ? t("{name} was added to {space}", { name: person.name, space: where })
      : t("{name} is now “{standing}” in {space}", { name: person.name, standing: standingLabel(next, person.ai ?? person.type === "agent"), space: where });
    addToast(message, "success", { label: t("Undo"), onClick: () => void change(person, space, previous, false) });
  // `previousOf` and `reload` are read at call time through the caller's refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, standingLabel]);
  return { change, busyCell };
}

/** One space's line for one AI: its name and the standing menu (「不在」 says the AI is not in this space). */
export function StandingCell({ person, space, value, busy, readOnly, onChange }: {
  person: { id: string; name: string; ai?: boolean };
  space: Space;
  value: Standing;
  busy: boolean;
  readOnly?: boolean;
  onChange: (next: Standing) => void;
}) {
  const t = useT();
  const where = spaceLabel(space);
  return (
    <li className="standing-cell">
      <span className="standing-cell-name">{where}</span>
      <PermissionControl label={t("{name} in {space}", { name: person.name, space: where })} name={person.name} leave="skip"
        ai={person.ai} value={value} readOnly={readOnly} busy={busy} onChange={onChange} />
    </li>
  );
}
