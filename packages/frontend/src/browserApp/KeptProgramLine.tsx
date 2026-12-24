// Whether this page opens with no network (lib/keptProgram.ts), in the person's words. It says so only when it does.

import { Button } from "../components/ui";
import { t } from "../lib/i18n";
import { downloadProgramNow, takeNewerWithoutKeeping, useKeptProgram, type KeptProgram } from "../lib/keptProgram";
import { thisPlace } from "../lib/localOnlyStatus";

function sentence({ copy, progress }: KeptProgram): string {
  const place = thisPlace();
  if (copy === "ready") return t("Opens without a network: the program is kept in {place}. Reading the text of scanned pages needs a network the first time.", { place });
  if (copy === "getting" && progress) return t("Keeping the program in {place} ({done}/{total} files). It does not open without a network yet.", { place, done: progress.done, total: progress.total });
  if (copy === "no-space") return t("There is not enough space in {place} to keep the program, so it does not open without a network.", { place });
  if (copy === "released") return t("The stored program was removed to make room for your notes in {place}, so it does not open without a network now.", { place });
  if (copy === "saving-data") return t("Data saver is on, so the program was not downloaded. It does not open without a network.");
  if (copy === "unsupported") return t("This browser cannot keep the program, so it needs a network to open.");
  return t("The program is not kept in {place} yet. It does not open without a network.", { place });
}

export default function KeptProgramLine() {
  const kept = useKeptProgram();
  return (
    <>
      <p className="trial-dialog-line" data-kept-program={kept.copy}>{sentence(kept)}</p>
      {kept.newer === "held-back" && <p className="trial-dialog-line">{t("There is a newer version. Data saver is on, so it was not downloaded.")}</p>}
      {kept.newer === "not-kept" && (
        <>
          <p className="trial-dialog-line">{t("A newer version could not be kept whole (the download stopped, or there is not enough space). You can use it now without keeping it: then it needs a network to open.")}</p>
          {kept.hostUnreachable && <p className="trial-dialog-line" role="status">{t("The newer version could not be reached just now, so this one stays. Try again once the connection is steady.")}</p>}
          <Button type="button" variant="secondary" onClick={() => void takeNewerWithoutKeeping()}>{t("Use the newer version now")}</Button>
        </>
      )}
      {kept.newer === "other-tabs" && <p className="trial-dialog-line">{t("The newer version is ready. Close the other Onden tabs, then reload to use it.")}</p>}
      {(kept.copy === "saving-data" || kept.newer === "held-back") && (
        <Button type="button" variant="secondary" onClick={() => void downloadProgramNow()}>{t("Download it now")}</Button>
      )}
    </>
  );
}
