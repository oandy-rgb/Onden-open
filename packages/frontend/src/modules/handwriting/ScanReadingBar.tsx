import { hostCan } from "../../lib/hostCapabilities";
import { Button } from "../../components/ui";
import { tn, useT } from "../../lib/i18n";
import type { ScanReading } from "./useScanReading";

/** Where the reading of the scanned pages is (useScanReading), with what can be done about it: one line above the pages. */
export function ScanReadingBar({ reading, onStop, onMore, onDismiss }: { reading: ScanReading; onStop: () => void; onMore: () => void; onDismiss: () => void }) {
  const t = useT();
  if (reading.state === "idle" || (reading.state === "ended" && reading.outcome === "done")) return null;
  const said = reading.state === "reading"
    ? reading.progress.recognising || reading.progress.done > 0
      ? t("Reading the text of scanned pages ({done}/{total})…", { done: reading.progress.done, total: reading.progress.total })
      : t("Reading the text of the pages…")
    : reading.state === "failed" ? (hostCan("backendHere")
      ? t("The text of the scanned pages could not be read. The first time needs a network, to download what reads them.")
      : t("The text of the scanned pages could not be read. Try again when you are online."))
    : reading.outcome === "full" ? t("This note holds as much PDF text as it can; the text of the remaining pages is not kept.")
    : reading.outcome === "stopped" ? tn("Stopped reading scanned pages. 1 page left.", "Stopped reading scanned pages. {n} pages left.", reading.left)
    : tn("1 scanned page not read yet.", "{n} scanned pages not read yet.", reading.left);
  return (
    <div className="handwriting-scan-bar" role="status" data-scan-reading={reading.state === "ended" ? reading.outcome : reading.state}>
      <span>{said}</span>
      {reading.state === "reading" && <Button size="sm" variant="ghost" onClick={onStop}>{t("Stop")}</Button>}
      {(reading.state === "failed" || (reading.state === "ended" && (reading.outcome === "more" || reading.outcome === "stopped"))) && (
        <Button size="sm" variant="ghost" onClick={onMore}>{t("Keep reading")}</Button>
      )}
      {reading.state === "ended" && reading.outcome === "full" && <Button size="sm" variant="ghost" onClick={onDismiss}>{t("OK")}</Button>}
    </div>
  );
}
