import { Users } from "lucide-react";

import { useT } from "../lib/i18n";
import { openSpacesAndMembers } from "../lib/settingsRequest";
import { classNames } from "../lib/utils";
import { openSpacePage } from "../modules";
import { Pressable } from "./ui";

/** A space's title in the sidebar; a note dragged onto it is offered a move to the space's top level
 *  (hooks/useSidebarDrag). The name opens the space's page. A shared space also opens its own
 *  「成員與權限」 (Settings › 空間與成員, showing only that space). */
export default function SpaceHeading({ spaceId, label, shared, dropping, first }: { spaceId: string; label: string; shared: boolean; dropping?: boolean;
  /** The first in the list: nothing above it to stand clear of. */ first?: boolean }) {
  const t = useT();
  return (
    <div className={classNames("sb-space-heading phone-section-heading", first && "sb-space-heading--first", dropping && "sb-drop-into")} role="heading" aria-level={3} data-sb-space-id={spaceId}
      title={dropping ? t("Move to {space}", { space: label }) : undefined}>
      {spaceId ? (
        <Pressable type="button" className="sb-space-heading__label sb-space-heading__open" onClick={() => openSpacePage(spaceId)}>{label}</Pressable>
      ) : <span className="sb-space-heading__label">{label}</span>}
      {shared && (
        <Pressable type="button" className="sb-space-members" onClick={() => openSpacesAndMembers(spaceId)}
          aria-label={t("Members and permissions of {space}", { space: label })} title={t("Members and permissions")}>
          <Users size={12} className="sb-space-members__icon" aria-hidden="true" /> <span className="sb-space-members__text">{t("Members and permissions")}</span>
        </Pressable>
      )}
    </div>
  );
}
