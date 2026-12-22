import { useState } from "react";
import { copyText } from "../lib/clipboard";
import { addToast } from "../lib/appStore";
import { useIsMobile } from "../hooks/useIsMobile";
import { reloadForNewBuild } from "../lib/buildVersion";
import { retryLocalCopySave } from "../lib/data";
import { tn, useT } from "../lib/i18n";
import { reloadForNewVersion, type ReloadVerdict } from "../lib/lazyWithReload";
import type { Change } from "../lib/whatsNewText";
import type { DeviceNoticeState } from "./DeviceNotices";
import WhatsNewCard from "./WhatsNewCard";
import { displayTitle } from "../lib/noteLabel";
import "./DeviceNotices.css";
import { Button, Pressable, TopLayerPortal, layerClass } from "./ui";

/** The notices DeviceNotices decided to show (it stays mounted at boot and loads this when one is due). */
export default function DeviceNoticesShown({ state: { localCopy, newVersion, serverOld, copyUnsaved, deviceNotice, showWhatsNew }, unseen, markAllSeen }: {
  state: DeviceNoticeState; unseen: readonly Change[]; markAllSeen: () => void;
}) {
  const t = useT();
  const phone = useIsMobile();
  const [reloading, setReloading] = useState(false);
  const [retrying, setRetrying] = useState(false);

  // Success clears the notice through the worker's event; a repeated failure
  // leaves it as it is (the worker already tells the page only once).
  async function retrySave() {
    setRetrying(true);
    try { await retryLocalCopySave(); } catch { /* still full: the notice stays */ }
    finally { setRetrying(false); }
  }

  function tellWhyNot(verdict: Exclude<ReloadVerdict, { kind: "safe" }>) {
    if (verdict.kind === "memory-only") {
      const titles = verdict.notes.map((note) => displayTitle(note.title));
      const text = verdict.notes.flatMap((note) => note.text ? [note.text] : []).join("\n\n");
      const message = titles.length === 1
        ? t("The changes to \"{title}\" aren't saved anywhere yet, so the page can't reload. Copy the text first.", { title: titles[0] })
        : t("The changes to {n} notes (\"{title}\" and others) aren't saved anywhere yet, so the page can't reload. Copy the text first.", { n: titles.length, title: titles[0] });
      addToast(message, "error", text ? { label: t("Copy text"), onClick: () => void copyText(text) } : undefined);
    } else if (verdict.kind === "local-queue") {
      addToast(tn("1 change is still waiting on this device's local storage, so the page can't reload yet. Try again in a moment.", "{n} changes are still waiting on this device's local storage, so the page can't reload yet. Try again in a moment.", verdict.waiting), "error");
    } else if (verdict.kind === "typing") {
      addToast(t("The note changed just now, so the page didn't reload. Press reload again once it's saved."), "info");
    } else if (verdict.kind === "offline") {
      addToast(t("No network right now, so the new version can't load. Reload once you're back online."), "info");
    } else {
      addToast(t("Couldn't confirm your text is saved, so the page can't reload. Try again in a moment."), "error");
    }
  }

  // `how`: for a newer build, or (the copy stopped answering) a plain reload, which opens the copy again and sends the
  // queue it holds. Both save drafts first.
  async function reload(how: () => Promise<ReloadVerdict> = reloadForNewBuild) {
    setReloading(true);
    let verdict: ReloadVerdict;
    try { verdict = await how(); } catch { verdict = { kind: "unknown" }; }
    if (verdict.kind !== "safe") {
      setReloading(false);
      tellWhyNot(verdict);
    }
  }

  const whatsNew = showWhatsNew && <div className={`${layerClass.fixed} device-notices device-notices--whats-new`}>
    <WhatsNewCard unseen={unseen} onSeen={markAllSeen} compact={phone} />
  </div>;
  if (!deviceNotice) return whatsNew || null;
  return <><TopLayerPortal><div className={`${layerClass.fixed} device-notices`} role="status">
    {localCopy === "restarting" && <p className="device-notice">{t("Local copy temporarily unavailable")}</p>}
    {localCopy === "none" && <p className="device-notice">{t("This device has no offline copy")}</p>}
    {localCopy === "unresponsive" && <p className="device-notice device-notice--wide">
      {t("This device's offline copy isn't responding. Your notes on this device are kept; reload the page to open it again.")}
      {" "}<Pressable type="button" className="device-notice-retry" onClick={() => void reload(reloadForNewVersion)} disabled={reloading}>{t("Reload page")}</Pressable>
    </p>}
    {copyUnsaved && <p className="device-notice device-notice--wide">
      {t("This device couldn't save its offline copy (its storage may be full), so recent changes may not be saved to this device yet. They sync again once you're back online. Free up space, then retry.")}
      {" "}<Pressable type="button" className="device-notice-retry" onClick={() => void retrySave()} disabled={retrying}>{t("Retry")}</Pressable>
    </p>}
    {serverOld && <p className="device-notice device-notice--wide">{t("The server needs an update. You are seeing this device's copy; your changes are kept here and will be sent once it is updated.")}</p>}
    {newVersion && <p className="device-notice device-notice--action">
      <Button type="button" onClick={() => void reload()} disabled={reloading}>{t("New version available — reload")}</Button>
    </p>}
  </div></TopLayerPortal>{whatsNew}</>;
}
