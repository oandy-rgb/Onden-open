// The saved-view collection surface (list / table / kanban / calendar /
// gallery over a tag's members). Import from "components/collections".
export type { SavedView } from "./CollectionView";
// The view editor loads when a person first edits a view's filters; lib/offlineWarmup.ts fetches it ahead.
// A saved view's rows load when such a view opens, not at boot (lib/offlineWarmup.ts fetches them ahead).
export const loadCollectionView = () => import("./CollectionView");
export const loadViewBuilder = () => import("./ViewBuilder");
// Keep the view choices, their field defaults and the panel together behind one lazy entry.
export const loadAddViewMenu = () => import("./AddViewMenu");
// The one-line 「add a note」 of a view; also what a phone's tag page with no notes offers.
export const loadQuickAddRow = () => import("./QuickAddRow");
