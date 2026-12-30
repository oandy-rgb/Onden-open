// 「在外部 App 開始」 in the note's ⋯, only for a note of a space the person set up (Settings › AI). It writes nothing
// to the note, so a person who may only read it has it too, and it needs no connection.

import { MenuItem } from "./ui";
import { isHttpUrl } from "@onden/markdown";
import { useT } from "../lib/i18n";
import { addToast } from "../lib/appStore";
import { copyText } from "../lib/clipboard";
import { leaveFor } from "../lib/pageUrl";
import { desktopOpenLink } from "../lib/desktopBridge";
import { openInNewTab } from "../lib/pressFeedback";
import { startPrompt, wayOf } from "../lib/startElsewhere";
import { settingFor, useStartSettings } from "../lib/startElsewherePref";
import { noteAddress } from "../hooks/useUrlLocation";

export function StartElsewhereMenuItem({ nodeId, spaceId, group }: { nodeId: string; spaceId: string; group?: string }) {
  const t = useT();
  const setting = settingFor(useStartSettings(), spaceId);
  const way = wayOf(setting?.way);
  if (!setting || !way || way.problem(setting.value) !== null) return null;
  const start = () => {
    const note = { id: nodeId, address: noteAddress(nodeId) };
    const draft = startPrompt(note);
    const opening = way.open(draft, note, setting.value);
    if (!opening) { addToast(t("This link cannot be opened. Change it in Settings › AI."), "error"); return; }
    const copy = () => { void copyText(draft); };
    if ("copy" in opening) { copy(); return; }
    // A web page opens beside Onden; any other link goes to its app and this page stays.
    if (isHttpUrl(opening.link)) { openInNewTab(opening.link); return; }
    // The desktop window drops an app's link it navigates to; its shell takes it from this press.
    const openInShell = desktopOpenLink();
    if (openInShell) void openInShell(opening.link);
    else leaveFor(opening.link);
    // A browser says nothing when no app takes the link, so the ways round it are offered, never taken by themselves.
    addToast(t("Opening the app. If nothing happens, it may not be installed."), "info", { label: t("Copy text"), onClick: copy });
    const { web } = opening;
    if (web) addToast(t("You can also use the web version."), "info", { label: t("Use the web version"), onClick: () => openInNewTab(web) });
  };
  const row = <MenuItem onSelect={start}>{t("Start in another app")}</MenuItem>;
  return group ? <div className={group}>{row}</div> : row;
}
