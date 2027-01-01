import { useState } from "react";
import { t, useT } from "../lib/i18n";
import { reloadForNewVersion } from "../lib/lazyWithReload";
import { Button } from "./ui";

/** The reload offered for a part whose file did not load: it saves open text first. Answers why the page stayed,
 *  or nothing when it is reloading. */
export async function reloadForPart(): Promise<string | undefined> {
  const verdict = await reloadForNewVersion({}).catch(() => ({ kind: "unknown" } as const));
  if (verdict.kind === "safe") return undefined;
  return verdict.kind === "offline"
    ? t("No network right now. Reload once you're back online.")
    : t("Couldn't confirm your text is saved, so the page can't reload. Try again in a moment.");
}

export default function ReloadPart() {
  const t = useT();
  const [reloading, setReloading] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  async function reload() {
    if (reloading) return;
    setReloading(true);
    setRefusal(undefined);
    const why = await reloadForPart();
    if (why === undefined) return;
    setReloading(false);
    setRefusal(why);
  }
  return (
    <>
      {refusal && <p role="status">{refusal}</p>}
      <Button type="button" disabled={reloading} onClick={() => void reload()}>{t("Reload")}</Button>
    </>
  );
}
