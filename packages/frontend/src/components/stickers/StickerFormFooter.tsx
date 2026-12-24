// The end of a sticker form (the 「存成貼紙」 dialog, 改名／搬到別集): the too-long-name notice and the Cancel / Save buttons.
import { STICKER_LIMITS } from "@onden/markdown/ink";
import { useT } from "../../lib/i18n";
import { Button } from "../ui";
import "./StickerForm.css";

export default function StickerFormFooter({ tooLong, busy, onCancel }: { tooLong: boolean; busy: boolean; onCancel: () => void }) {
  const t = useT();
  return (
    <>
      {tooLong && <p className="confirm-dialog-message" role="alert">{t("A name can be at most {n} characters.", { n: STICKER_LIMITS.nameChars })}</p>}
      <div className="confirm-dialog-actions">
        <Button variant="secondary" type="button" onClick={onCancel} disabled={busy}>{t("Cancel")}</Button>
        <Button variant="primary" type="submit" disabled={busy || tooLong}>{busy ? t("Saving…") : t("Save")}</Button>
      </div>
    </>
  );
}
