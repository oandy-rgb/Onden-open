import { useT } from "../lib/i18n";
import { memberLabel } from "../lib/actorLabel";
import { displayTitle } from "../lib/noteLabel";
import type { MoveEffect } from "../lib/moveToSpace";
import { Button } from "./ui";

// What moving notes to another space changes: every note that goes, who gains
// and loses sight of them, and that the version history goes along. The one place
// that words it, for every confirmation before such a move (MoveToSpaceConfirm
// and the publish dialog's 「移到發布空間」).
export default function MovePreviewSummary({ preview, onManageSpace }: { preview: MoveEffect; onManageSpace: (spaceId: string) => void }) {
  const t = useT();
  // People only: the built-in System account is an agent actor and is no one to tell about.
  const gainingPeople = preview.gain.filter((m) => m.type !== "agent");
  return (
    <div className="space-dialog-preview" role="status">
      <p>{t(preview.moved.length === 1 ? "This note moves." : "These {n} notes move:", { n: preview.moved.length })}</p>
      {(preview.moved.length > 1 || preview.moved[0]?.trashed) && (
        <ul className="space-dialog-notes">
          {preview.moved.map((n) => <li key={n.id}>{displayTitle(n.title)}{n.trashed && <span> · {t("in the trash")}</span>}</li>)}
        </ul>
      )}
      {gainingPeople.length > 0 && <p>{t("Will be able to see it: {names}", { names: gainingPeople.map((m) => m.name).join("、") })}</p>}
      {preview.lose.length > 0 && <p>{t("Will no longer see it: {names}", { names: preview.lose.map((m) => memberLabel(m)).join("、") })}</p>}
      {preview.lose.length > 0 && preview.to.kind === "shared" && (
        <p>
          {preview.lose.some((m) => m.type === "agent") ? t("An AI helper that can't see it won't find this note. To let them, add them to {space} first.", { space: preview.to.name })
            : t("To let them keep seeing it, add them to {space} first.", { space: preview.to.name })}
          {" "}
          <Button type="button" variant="ghost" size="sm"
            onClick={() => onManageSpace(preview.to.id)}>{t("Manage who is in {space}", { space: preview.to.name })}</Button>
        </p>
      )}
      {gainingPeople.length === 0 && preview.lose.length === 0 && <p>{t("The same people can see it.")}</p>}
      <p className="space-dialog-warning">{t("Its version history moves with it, including text you deleted earlier.")}</p>
    </div>
  );
}
