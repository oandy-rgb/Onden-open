// The note's place in the grey line under its title (NoteMetaLine), never behind ⋯ (owner: ⋯ is not where people look).
// With a place: 「📍 台北101 · 在地圖開啟」 — the name opens the place dialog (change or remove it), the link opens Google Maps.
// Without one, someone who may edit sees 「＋ 地點」, folded like the tags' ＋ on a wide screen until the title is pointed at.
// The dialog is loaded when it is first opened.
import { Suspense, useState } from "react";
import { MapPin, Plus } from "lucide-react";
import { decodePlace, placeMapsUrl, PLACE_ATTR } from "@onden/markdown/place";
import type { ContentNode } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { classNames } from "../../lib/utils";
import { Link, Pressable } from "../ui";

const NotePlaceDialog = lazyWithReload(() => import("./NotePlaceDialog"), { floats: true });

export default function NotePlaceLine({ node, canEdit }: { node: ContentNode; canEdit: boolean }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  // A value this version does not read shows as no place.
  const place = decodePlace(node.attrs?.[PLACE_ATTR]);
  if (!place && !canEdit) return null;
  return (
    <span className={classNames("note-place-row", !place && "note-place-row--empty")} aria-label={t("Place")}>
      {place ? (
        <>
          {canEdit
            ? <Pressable type="button" className="note-history-link note-place-name tap-target" onClick={() => setEditing(true)}
                title={t("Change or remove the place")}><MapPin size={12} aria-hidden="true" /> {place.name}</Pressable>
            : <span className="note-place-name"><MapPin size={12} aria-hidden="true" /> {place.name}</span>}
          <Link className="note-history-link note-place-open tap-target" href={placeMapsUrl(place)} target="_blank">{t("Open in map")}</Link>
        </>
      ) : (
        <Pressable type="button" className="prop-tag prop-tag--add note-place-add tap-target" onClick={() => setEditing(true)}>
          <Plus size={12} aria-hidden="true" /> {t("Place")}
        </Pressable>
      )}
      {editing && (
        <Suspense fallback={null}>
          <NotePlaceDialog nodeId={node.id} title={node.title} place={place} onClose={() => setEditing(false)} />
        </Suspense>
      )}
    </span>
  );
}
