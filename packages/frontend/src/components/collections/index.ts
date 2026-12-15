// The saved-view collection surface (list / table / kanban / calendar /
// gallery over a tag's members). Import from "components/collections".
export type { SavedView } from "./CollectionView";
export { layoutNames, paramOptions } from "./paramOptions";
export { layoutChoices, missingFieldHint, placementChanges } from "./layoutChoices";
export type { LayoutChoice, LayoutParam } from "./layoutChoices";
export { viewNameParts } from "./viewNames";
// The view editor loads when a person first edits a view's filters; lib/offlineWarmup.ts fetches it ahead.
// A saved view's rows load when such a view opens, not at boot (lib/offlineWarmup.ts fetches them ahead).
export const loadCollectionView = () => import("./CollectionView");
export const loadViewBuilder = () => import("./ViewBuilder");
// The panel behind the tab row's 「＋」 and its layout chooser load when it opens: boot code reads this index (viewTabs/useAddView), so nothing here
// imports the chooser (LayoutChooser.tsx) statically; what the tab row reads at boot is in ./layoutChoices.
export const loadAddViewPanel = () => import("./AddViewPanel");
