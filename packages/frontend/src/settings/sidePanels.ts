import type { EnumSettingDef } from "../lib/settingsTypes";
import { readPanelPolicy, setPanelPolicy } from "../lib/paneWidths";

export const SIDE_PANELS: EnumSettingDef = {
  id: "appearance.side_panels",
  tab: "appearance",
  label: "Side panels",
  description: "On tablets and computers, Automatic shows one side at a time when the workspace is narrow.",
  keywords: ["sidebar", "inspector", "側欄", "資訊欄", "筆記列表"],
  type: "enum",
  default: "auto",
  onThisDevice: true,
  get: readPanelPolicy,
  set: setPanelPolicy,
  options: [
    { value: "auto", label: "Automatic" },
    { value: "single", label: "One side at a time" },
    { value: "both", label: "Allow both sides" },
  ],
};
