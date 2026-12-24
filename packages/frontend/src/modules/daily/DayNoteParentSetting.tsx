// The daily-notes module's one setting: the note new day notes go under.
// Unset = the personal space's top level (as before the setting). It is kept
// for the signed-in account on the server (lib/data/dayNoteParentStore, via
// lib/data/dayNotes dayNoteParentSetting), so it follows the person to every
// device and the widget updates when another device changes it. A chosen note
// that is not in the loaded notes yet is not "gone": the choice is kept and
// only a finished load can say the note is missing. It only decides
// where openToday CREATES a note; existing day notes stay where they are and
// are still found. Moving the existing ones under the parent is a separate,
// explicit click (「把現有的 N 篇日記移到這裡」): each is an ordinary reparent
// through the note writer (evented, undoable), never done automatically.

import { keyBetween } from "@onden/markdown/contract";
import { useMemo, useState } from "react";
import { addToast, useAllNodes, useBootstrapped } from "../../lib/appStore";
import { dayNotesOutside, noteStructure, noteWriter, usableDayNoteParent } from "../../lib/data";
import { dayNoteParentSetting, useDayNoteParent } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { dayNoteParentGroups } from "../../lib/placeGroups";
import { personalSpaceId } from "../../lib/spaces";
import { Button } from "../../components/ui";
import PlaceSheet from "../../components/PlaceSheet";
import type { SettingContext } from "../../lib/settingsTypes";
import { nodeIndexOf } from "../../lib/nodeIndex";

export default function DayNoteParentSetting(_props: { ctx: SettingContext }) {
  const t = useT();
  const nodes = useAllNodes();
  const bootstrapped = useBootstrapped();
  const { value: parentId } = useDayNoteParent();
  const [picking, setPicking] = useState(false);
  const [moving, setMoving] = useState(false);
  const spaceId = personalSpaceId();
  const parent = parentId ? nodeIndexOf(nodes).get(parentId) : undefined;
  const usable = usableDayNoteParent(nodes, parentId, spaceId);

  // Notes a day note may go under: your own (personal space), live, visible
  // content notes — not a day note itself.
  const groups = useMemo(() => dayNoteParentGroups(nodes, spaceId), [nodes, spaceId]);

  // Your day notes that live elsewhere (only offered once a usable parent is set).
  const outside = useMemo(() => usable ? dayNotesOutside(nodes, usable, spaceId) : [], [nodes, usable, spaceId]);

  async function moveHere() {
    if (!usable || moving) return;
    setMoving(true);
    // Oldest first, after the parent's current children.
    const last = noteStructure.children(usable).at(-1);
    let after: string | null = last?.order_key ?? null;
    let moved = 0;
    for (const day of outside) {
      try {
        const next = keyBetween(after, null);
        await noteWriter.patch(day.id, { parent_id: usable, order_key: next });
        after = next;
        moved += 1;
      } catch {
        // The note writer reported it; the others still move.
      }
    }
    setMoving(false);
    if (moved) addToast(t(moved === 1 ? "Moved {n} day note." : "Moved {n} day notes.", { n: moved }), "success");
  }

  function choose(id: string | null) {
    dayNoteParentSetting.set(id);
    setPicking(false);
  }

  return (
    <div className="day-note-parent">
      <p className="settings-hint">{t("Day notes you already have stay where they are and are still found.")}</p>
      <p className="settings-hint">{parentId
        ? (usable
          ? t("New day notes go under “{title}”.", { title: parent?.title || t("Untitled") })
          : !spaceId
            ? t("This device has not connected yet: today's diary is started under this note once it does.")
            : !parent && !bootstrapped
              ? t("New day notes go under the note you chose.")
              : t("The chosen note is gone or not in your personal space, so new day notes go at the top level."))
        : t("New day notes go at the top level of your personal space.")}</p>
      <div className="settings-row settings-row--actions">
        <Button type="button" variant="secondary" onClick={() => setPicking(true)} aria-haspopup="dialog" aria-expanded={picking}>
          {parentId ? t("Change note…") : t("Choose a note…")}
        </Button>
        {parentId && <Button type="button" variant="ghost" onClick={() => choose(null)}>{t("Use the top level")}</Button>}
      </div>
      {outside.length > 0 && (
        <div className="settings-row settings-row--actions">
          <Button type="button" variant="secondary" disabled={moving} onClick={() => void moveHere()}>
            {moving ? t("Moving…") : t(outside.length === 1 ? "Move {n} existing day note here" : "Move {n} existing day notes here", { n: outside.length })}
          </Button>
        </div>
      )}
      {picking && (
        <PlaceSheet title={t("Put day notes under…")} groups={groups} current={{ spaceId: null, parentId }} currentMark="chosen"
          searchLabel={t("Search notes…")} onPick={({ parentId: id }) => choose(id)} onClose={() => setPicking(false)} />
      )}
    </div>
  );
}
