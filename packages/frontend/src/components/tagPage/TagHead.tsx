import type { ReactNode } from "react";
import { Pin, PinOff } from "lucide-react";
import type { Tag } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { tagDisplayName } from "../../lib/tagFunctions";
import { useSidebarTagPrefs } from "../../hooks/useSidebarTagPrefs";
import { Pressable } from "../ui";
import { usePhonePage } from "../viewTabs";

/** The title row: path and name, the saving label (only while saving or
 *  when it failed), pin, and the ⋯ menu (`children`). Pin-to-topbar lives ON
 *  the tag page (TagsMode retirement). A tag's structure is its fields and
 *  views, each with its own entry below the title; no 「加功能」 here. */
export default function TagHead({ tag, parentPath, savingLabel, renameInput, children }: {
  tag: Tag; parentPath: string; savingLabel: string;
  /** Drawn in place of the title while the tag is renamed (a phone's ⋯). */
  renameInput?: ReactNode;
  children?: ReactNode;
}) {
  const t = useT();
  // A phone has pin in ⋯ (TagActionsMenu).
  const phone = usePhonePage();
  const { isPinned, togglePin } = useSidebarTagPrefs();
  const pinned = isPinned(tag.id);
  return (
    <div className="schema-lens-head">
      {renameInput ?? <h1 className="schema-lens-title">{!tag.schema_module && <span className="schema-lens-hash">#</span>}{parentPath && <span className="schema-lens-parent-path">{parentPath}</span>}{tagDisplayName(tag)}</h1>}
      {savingLabel && <span className="schema-lens-meta" role="status">{savingLabel}</span>}
      <div className="schema-lens-head-actions">
        {!phone && <Pressable
          type="button"
          className={`schema-lens-icon-btn schema-lens-pin${pinned ? " active" : ""}`}
          aria-pressed={pinned}
          aria-label={t(pinned ? "Unpin tag" : "Pin tag")}
          title={t(pinned ? "Unpin tag" : "Pin tag")}
          onClick={() => togglePin(tag.id)}
        >
          {pinned ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />}
        </Pressable>}
        {children}
      </div>
    </div>
  );
}
