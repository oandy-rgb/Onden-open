// The block above 「最近刪除」's list: notes deleted for good while another device was still changing them, each with what those changes were, in words, and
// what can be done with them (lib/history/rescueActions.ts: 「存成新筆記」, 「不要了」, and on a day's journal note 「放回 <那一天> 的日記」). Nothing shows when there is nothing to rescue; a list that fails to load shows an error with a retry instead.
import { useState } from "react";
import { Button, LoadError } from "../ui";
import { noteRescues, writeErrors } from "../../lib/data";
import { rescueActionsFor, type RescueAction } from "../../lib/history";
import { useT } from "../../lib/i18n";
import { displayTitle } from "../../lib/noteLabel";
import { failed, useLoad } from "./useLoad";
import type { RescueItem, RescueRow, RescueWith } from "@onden/contract";

type Props = { online: boolean; onNotice: (message: string) => void; /** After an action: the deleted list may have changed too (a new note). */ onChanged?: () => void };

export default function WorkspaceHistoryRescues({ online, onNotice, onChanged }: Props) {
  const t = useT();
  const [rows, reload] = useLoad(() => noteRescues.list(), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ row: string; message: string } | null>(null);
  // A failed read is not an empty list: the block says so and offers another try. An older backend (unavailable) has nothing to rescue, so it stays empty.
  if (failed(rows)) return <LoadError online={online} onRetry={reload} failed={t("Couldn't load the later changes.")} />;
  if (rows.status !== "ready" || rows.value.length === 0) return null;

  const item = (x: RescueItem): string => x.kind === "title" ? t("New title: {title}", { title: x.title })
    : x.kind === "body" ? t("Text: {words}", { words: x.preview })
      : t("{n} other changes", { n: x.count });
  const withPart = (w: RescueWith): string => w.kind === "tag" ? t("{n} tags", { n: w.count })
    : w.kind === "value" ? t("{n} field values", { n: w.count })
      : w.kind === "card" ? t("{n} places on a board", { n: w.count })
        : t("{n} other items", { n: w.count });
  const act = async (row: RescueRow, action: RescueAction) => {
    setBusy(row.id); setError(null);
    try {
      onNotice(await action.run(row, { t }));
      reload(); onChanged?.();
    } catch (e) {
      setError({ row: row.id, message: writeErrors.message(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="wh-rescues" aria-label={t("Changes made after a delete")}>
      <h3 className="wh-rescues-title">{t("Changes made after a delete")}</h3>
      <p className="wh-rescues-hint">{t("These notes were deleted for good while another device was still changing them. Keep the changes as a new note, or let them go.")}</p>
      <ul className="wh-notes">
        {rows.value.map((row) => (
          <li key={row.id} className="wh-deleted-row wh-rescue-row">
            <span className="wh-note-text">
              <span className="wh-note-title phone-list-text">{displayTitle(row.title)}</span>
              {row.items.map((x, k) => <span key={k} className="wh-note-meta wh-rescue-line phone-small-label">{item(x)}</span>)}
              {row.with.length > 0 && <span className="wh-note-meta phone-small-label">{t("With {list}", { list: row.with.map(withPart).join(t(", ")) })}</span>}
              {error?.row === row.id && <span className="wh-rescue-error" role="alert">{error.message}</span>}
            </span>
            <span className="wh-deleted-actions phone-control-text">
              {rescueActionsFor(row).map((action) => (
                <Button key={action.id} variant={action.quiet ? "ghost" : "secondary"} size="sm" className={"wh-touch" + (action.quiet ? " wh-purge" : "")}
                  disabled={!online || busy !== null} onClick={() => void act(row, action)}>
                  {action.label(t, row)}
                </Button>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
