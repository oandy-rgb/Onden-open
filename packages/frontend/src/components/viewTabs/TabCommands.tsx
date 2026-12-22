import { useT } from "../../lib/i18n";
import { requestSplitOpen } from "../../lib/splitViewStore";
import { requestViewSettings } from "../../lib/viewSettingsRequest";
import { defaultTabKey, keepsFirstPlace, type ViewTab } from "../../lib/viewTabs";
import { MenuItem, MenuSeparator } from "../ui";
import type { useViewTabActions } from "./useViewTabActions";

type Props = {
  ownerId: string;
  tab: ViewTab;
  tabs: readonly ViewTab[];
  activeKey: string;
  opposite?: "left" | "right";
  actions: ReturnType<typeof useViewTabActions>;
  onRename: (tab: ViewTab) => void;
  onSelect: (key: string) => void;
};

export default function TabCommands({ ownerId, tab, tabs, activeKey, opposite, actions, onRename, onSelect }: Props) {
  const t = useT();
  const index = tabs.indexOf(tab);
  const remove = () => {
    // Leave the tab after confirmation. When it was the only one, wait for
    // the server to bring Content back and let the row select it.
    const others = tabs.filter(other => other !== tab);
    void actions.remove(tab, () => {
      if (tab.key === activeKey && others.length) onSelect(defaultTabKey(others));
    });
  };
  const duplicate = async () => {
    const id = await actions.duplicate(tab);
    if (id) { requestViewSettings(id); onSelect(id); }
  };
  return (
    <>
      {opposite && <MenuItem onSelect={() => requestSplitOpen({ kind: "note", id: ownerId, tab: tab.key }, opposite)}>
        {t(opposite === "left" ? "Open on the left" : "Open on the right")}
      </MenuItem>}
      {tab.editable && <>
        {tab.kind !== "content" && <MenuItem onSelect={() => onRename(tab)}>{t("Rename")}</MenuItem>}
        <MenuItem disabled={index <= (keepsFirstPlace(tabs) ? 1 : 0)} onSelect={() => void actions.move(tab, index - 1)}>{t("Move left")}</MenuItem>
        <MenuItem disabled={index >= tabs.length - 1} onSelect={() => void actions.move(tab, index + 1)}>{t("Move right")}</MenuItem>
        {tab.kind === "view" && <MenuItem onSelect={() => void duplicate()}>{t("Make a variation…")}</MenuItem>}
      </>}
      {(tab.kind === "content" ? tab.hideable : tab.editable) && <>
        {(tab.editable || opposite) && <MenuSeparator />}
        <MenuItem danger onSelect={remove}>{tab.kind === "view" ? t("Delete view") : t("Remove tab")}</MenuItem>
      </>}
    </>
  );
}
