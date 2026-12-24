// Which settings page is open. The registry that fills each page is settings/registry.tsx.
// The pages follow the rules in docs/agents/decisions-ui.md (設定改版): related things
// share a page, in short sections; a long tool is its own step from one row.
export type TabId =
  | "account"
  | "appearance"
  | "notes"
  | "language"
  | "spaces"
  | "ai"
  | "modules"
  | "data"
  | "about"
  // Steps opened from a row of another page (TabSpec.parent); not rows of the list.
  | "navigation"
  | "toolbar"
  | "stickers"
  | "shortcuts"
  | "whatsnew";

/** A tab, or one feature's own page (`module:<id>`, opened from the 功能 page;
 *  it is not a row of the settings list). */
export type SettingsTab = TabId | `module:${string}`;

/** Pages that no longer exist, and where what was on them is now (`at`: the setting
 *  to bring into view there). Old deep links and "go to settings" buttons keep
 *  working through `resolveSettingsTab`. */
const MOVED_TABS = {
  writing: { tab: "notes" },
  launch: { tab: "navigation" },
  capture: { tab: "notes", at: "capture.destination" },
  handwriting: { tab: "notes", at: "handwriting.auto_shape" },
  time: { tab: "language", at: "time.clock" },
  notifications: { tab: "language", at: "notifications.push" },
  "module:capture": { tab: "notes", at: "capture.destination" },
  "module:handwriting": { tab: "notes", at: "handwriting.auto_shape" },
} as const satisfies Record<string, { tab: TabId; at?: string }>;

/** Ids an old link may still carry (see MOVED_TABS). */
export type MovedTabId = keyof typeof MOVED_TABS;

const TAB_IDS: ReadonlySet<string> = new Set<TabId>([
  "account", "appearance", "notes", "language", "spaces", "ai", "modules", "data", "about",
  "navigation", "toolbar", "stickers", "shortcuts", "whatsnew",
]);

const movedTo = (id: string): { tab: TabId; at?: string } | undefined =>
  Object.hasOwn(MOVED_TABS, id) ? MOVED_TABS[id as MovedTabId] : undefined;

/** The current page for any id a link may carry: a current tab, a feature page,
 *  or a page that moved. Anything else is null. */
export function resolveSettingsTab(id: string): SettingsTab | null {
  if (TAB_IDS.has(id)) return id as TabId;
  return movedTo(id)?.tab ?? (id.startsWith("module:") ? id as SettingsTab : null);
}

/** The setting a link to a moved page should land on, if it names one. */
export function settingsAnchor(id: string): string | null {
  return movedTo(id)?.at ?? null;
}
