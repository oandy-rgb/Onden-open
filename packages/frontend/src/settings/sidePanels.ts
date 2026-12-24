import type { EnumSettingDef } from "../lib/settingsTypes";
import { readPanelPolicy, setPanelPolicy } from "../lib/paneWidths";

export const SIDE_PANELS: EnumSettingDef = {
  id: "appearance.side_panels",
  tab: "appearance",
  label: "Side panels",
  // A phone shows one thing at a time, so there it is rarely wanted.
  lowOnPhone: true,
  keywords: ["sidebar", "inspector", "tablet", "computer", "narrow", "側欄", "資訊欄", "筆記列表", "平板", "電腦", "太窄"],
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
