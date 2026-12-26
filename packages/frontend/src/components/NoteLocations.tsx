import { useRef, useState } from "react";
import { CornerLeftUp, Layers } from "lucide-react";
import type { ContentNode } from "../lib/api";
import { addToast, useAllNodes, useOnline, usePointers } from "../lib/appStore";
import { useCapabilities } from "../lib/capabilities";
import { pins, placementRefusal } from "../lib/data";
import { useT } from "../lib/i18n";
import { displayTitle } from "../lib/noteLabel";
import { notePlaces, type NoteShortcut } from "../lib/notePlaces";
import { serverErrorMessage } from "../lib/serverErrors";
import { Button, Chip } from "./ui";
import "./NoteLocations.css";

// The info panel's 「位置」, in the 關係 tab where 「上層」 is: every place the
// note is shown — its home (主要, the parent_id) and its shortcuts (note_pointers)
// — each opening that place. Shown only when the note has a shortcut; without
// one, the tab keeps its plain 「上層」 row (InfoRelationsTab).
//
// A shortcut row offers 「從這裡拿掉」 (pins.unpin) and 「改成主要」
// (pins.makePrimary: the note moves there, its old home keeps it as a
// shortcut). A button that cannot work now is disabled with the reason written
// under the row — the placement rule's refusal (lib/data placementRefusal, in
// the server's words), no edit right, or no connection — never hidden, so the
// person learns why.
//
//   <NoteLocations node={node} onOpen={openNote} />

type Props = { node: ContentNode; onOpen: (id: string) => void };

/** Whether this note has a place besides its home (the caller shows NoteLocations instead of 「上層」). */
export function useHasShortcuts(noteId: string): boolean {
  const nodes = useAllNodes();
  const pointers = usePointers();
  return notePlaces(noteId, nodes, pointers).shortcuts.length > 0;
}

export default function NoteLocations({ node, onOpen }: Props) {
  const t = useT();
  const nodes = useAllNodes();
  const pointers = usePointers();
  const online = useOnline();
  const { canEdit } = useCapabilities(online);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const { home, shortcuts } = notePlaces(node.id, nodes, pointers);
  if (shortcuts.length === 0) return null;

  /** Why 「改成主要」 cannot run for `place` now, in plain words; null when it can. */
  function primaryRefusal(place: NoteShortcut): string | null {
    if (!online) return t("Needs a connection");
    // The move writes the note; the old home's new shortcut writes that parent.
    if (!canEdit(node) || (home && !canEdit(home))) return serverErrorMessage("forbidden", undefined);
    const refusal = placementRefusal(place.parent, node, { nodes, canEdit });
    return refusal ? serverErrorMessage(refusal, undefined) : null;
  }
  /** Why 「從這裡拿掉」 cannot run: removing a shortcut writes the place it is in. */
  const removeRefusal = (place: NoteShortcut): string | null => (canEdit(place.parent) ? null : serverErrorMessage("forbidden", undefined));

  async function run(pointerId: string, work: () => Promise<unknown>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(pointerId);
    try {
      await work();
    } catch {
      // The writer reported it once.
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }
  const makePrimary = (place: NoteShortcut) => run(place.pointer.id, async () => {
    const outcome = await pins.makePrimary(place.pointer.id);
    if (outcome === "done") addToast(t("Main place is now “{title}”", { title: displayTitle(place.parent.title) }), "success");
  });

  return (
    <section className="info-relations-section note-locations" aria-labelledby="note-locations-heading">
      <h3 id="note-locations-heading" className="info-relations-heading phone-small-label">{t("Where this note is")}</h3>
      <ul className="links-relation-list">
        <li className="note-location">
          {home ? (
            <Button variant="ghost" size="sm" className="links-relation-row" onClick={() => onOpen(home.id)}>
              <CornerLeftUp size={16} aria-hidden="true" />
              <span className="links-relation-title phone-list-text">{displayTitle(home.title)}</span>
              <Chip>{t("Main")}</Chip>
            </Button>
          ) : (
            <p className="note-location-top info-panel-quiet">{t("Top level")} <Chip>{t("Main")}</Chip></p>
          )}
        </li>
        {shortcuts.map((place) => {
          const primaryWhy = primaryRefusal(place);
          const removeWhy = removeRefusal(place);
          const working = busy === place.pointer.id;
          return (
            <li key={place.pointer.id} className="note-location">
              <Button variant="ghost" size="sm" className="links-relation-row" onClick={() => onOpen(place.parent.id)}>
                <Layers size={16} aria-hidden="true" />
                <span className="links-relation-title phone-list-text">{displayTitle(place.parent.title)}</span>
              </Button>
              <div className="note-location-actions">
                <Button size="sm" disabled={!!removeWhy || busy !== null}
                  onClick={() => void run(place.pointer.id, () => pins.unpin(place.pointer.id))}>
                  {t("Remove from here")}
                </Button>
                <Button size="sm" disabled={!!primaryWhy || busy !== null} aria-busy={working}
                  onClick={() => void makePrimary(place)}>
                  {t("Make main")}
                </Button>
              </div>
              {(primaryWhy || removeWhy) && <p className="note-location-why">{primaryWhy ?? removeWhy}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
