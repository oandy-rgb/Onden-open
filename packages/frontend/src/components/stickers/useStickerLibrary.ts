// A person's stickers as the screens that list them need them (the panel, Settings › 手寫): the live ones, the ones in 「最近刪除的貼紙」, why the list could
// not be read, and `reload`. The list is read from the server (lib/data stickerWriter); every write is the caller's, followed by `reload`.
import { useCallback, useEffect, useState } from "react";
import type { Sticker } from "@onden/contract";
import { stickerWriter, writeErrors } from "../../lib/data";
import { useT } from "../../lib/i18n";

export function useStickerLibrary() {
  const t = useT();
  const [live, setLive] = useState<Sticker[] | null>(null);
  const [deleted, setDeleted] = useState<Sticker[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([stickerWriter.list(false), stickerWriter.list(true)]);
      setLive(a); setDeleted(b); setLoadError(null);
    } catch (error) {
      setLoadError(writeErrors.requestMessage(error, t("Could not load your stickers.")));
    }
  }, [t]);
  useEffect(() => { void reload(); }, [reload]);
  return { live, deleted, loadError, reload };
}
