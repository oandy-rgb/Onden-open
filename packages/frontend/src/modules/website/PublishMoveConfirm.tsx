import { Button } from "../../components/ui";
import { memberLabel } from "../../lib/actorLabel";
import { useT } from "../../lib/i18n";
import { displayTitle } from "../../lib/noteLabel";
import type { usePublishMove } from "./usePublishMove";

/** The question before a move into a publishing space: every note that goes, and who sees them. */
export default function PublishMoveConfirm({ mover }: { mover: ReturnType<typeof usePublishMove> }) {
  const t = useT();
  const { plan } = mover;
  if (!plan) return null;
  // People only, as in MovePreviewSummary: the built-in System account is an agent actor and is no one to tell about.
  const gaining = plan.gain.filter((m) => m.type !== "agent");
  return (
    <div className="publish-left-out-confirm" role="status">
      {mover.changed && <p className="publish-review-hint">{t("This changed since you looked. Check it again before moving.")}</p>}
      <p>{t("Move {n} notes to “{space}” so they can be published?", { n: plan.notes.length, space: mover.destinationName })}</p>
      <ul className="publish-review-list publish-move-notes">
        {plan.notes.map((n) => (
          <li key={n.id}>{displayTitle(n.title)}{n.trashed && <span className="publish-review-note"> · {t("in the trash")}</span>}</li>
        ))}
      </ul>
      <p className="publish-review-hint">
        {gaining.length > 0
          ? t("These people will be able to see them: {names}", { names: gaining.map((m) => m.name).join("、") })
          : t("No one new will be able to see them.")}
      </p>
      {plan.lose.length > 0 && (
        <p className="publish-review-hint">{t("These people will no longer see them: {names}", { names: plan.lose.map((m) => memberLabel(m)).join("、") })}</p>
      )}
      <p className="publish-review-hint">{t("Notes under the ones you marked move too and can go on the site at the next publish. Version history moves with them, including text you deleted earlier.")}</p>
      <div className="publish-left-out-actions">
        <Button variant="primary" disabled={mover.working} onClick={() => void mover.move()}>{mover.working ? t("Moving…") : t("Move")}</Button>
        <Button variant="ghost" disabled={mover.working} onClick={mover.cancel}>{t("Cancel")}</Button>
      </div>
    </div>
  );
}
