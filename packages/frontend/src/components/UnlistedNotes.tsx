// The notes of a turned-off feature that the note tree does not list (lib/featureNotes). Turning a feature off does
// not put them back, so its own page (settings/ModuleSettingsPage) is where they are found.
import { useMemo, useState } from "react";
import { useAllNodes, useTagRows } from "../lib/appStore";
import { featureNotesOf } from "../lib/featureNotes";
import { tn, useT } from "../lib/i18n";
import { displayTitle } from "../lib/noteLabel";
import { isShownNote } from "../lib/nodeTags";
import { useSpaces } from "../lib/spaces";
import { Button, Pressable } from "./ui";
import "./TagTidy.css";

export default function UnlistedNotes({ moduleId, online, openNote }: { moduleId: string; online: boolean; openNote?: (id: string) => void }) {
  const t = useT();
  const nodes = useAllNodes();
  const tags = useTagRows();
  const { spaces } = useSpaces(online);
  const [open, setOpen] = useState(false);
  const notes = useMemo(() => {
    const whose = featureNotesOf({ nodes, tags: tags ?? [], spaces });
    return nodes.filter((node) => {
      const claim = isShownNote(node) ? whose(node) : null;
      return claim?.feature === moduleId && !claim.listedInTree;
    }).sort((a, b) => b.title.localeCompare(a.title));
  }, [nodes, tags, spaces, moduleId]);
  if (notes.length === 0) return null;
  return (
    <section className="tag-tidy">
      <p className="tag-tidy-line">
        <span>{tn("1 note of this feature is kept out of the note list", "{n} notes of this feature are kept out of the note list", notes.length)}</span>
        <Button variant="ghost" size="sm" className="tag-tidy-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t(open ? "Hide the list" : "Show the list")}
        </Button>
      </p>
      {open && (
        <ul className="tag-tidy-removed">
          {notes.map((note) => (
            <li key={note.id}>
              <Pressable type="button" className="tag-tidy-tag" onClick={() => openNote?.(note.id)}>{displayTitle(note.title)}</Pressable>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
