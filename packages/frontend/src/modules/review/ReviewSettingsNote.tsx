import { useT } from "../../lib/i18n";

/** Settings › Features › Review: where the scheduler's two numbers are read from. It only says so: the numbers
 *  have no form here (the server reads them in modules/review/service.ts, loadReviewTags). */
export default function ReviewSettingsNote() {
  const t = useT();
  return (
    <div>
      <p className="settings-hint">{t("Only the review module's own tag is read for the recall target and the longest interval. These settings on any other tag do nothing.")}</p>
      <p className="settings-hint">{t("Without that tag the defaults apply. This page has no fields for changing them.")}</p>
    </div>
  );
}
