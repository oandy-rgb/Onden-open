import { useDismiss } from "../hooks/useEscapeKey";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { SETTINGS, settingsSections, TABS } from "./registry";
import { searchMatches, settingMatches, TabBody } from "./SettingRenderer";
import { useUnseenChanges } from "../hooks/useUnseenChanges";
import { Avatar, useAccountName, useAccountStatus } from "./AccountSetting";
import { useT } from "../lib/i18n";
import { useIsOwner } from "../lib/capabilities";
import { useJoinScreenHere, useNoteConflicts } from "../lib/data";
import type { SettingContext, SettingDef, TabSpec } from "../lib/settingsTypes";
import { resolveSettingsTab, settingsAnchor, type MovedTabId, type SettingsTab } from "../lib/settingsTab";
import { isAlwaysOn, MODULE_SETTINGS, MODULES } from "../modules";
import { moduleDeclaration } from "../modules/manifests";
import ModuleSettingsPage, { featureTitleOf, useSettingsModules } from "./ModuleSettingsPage";
import "./SettingsModal.css";
import { Button, Chip, DISMISS_PROPS, Modal, Pressable, SearchField } from "../components/ui";
import { useIsMobile } from "../hooks/useIsMobile";
import { useFailedDeliveries } from "../hooks/useFailedDeliveries";
import { refreshPushStatus, usePushStatus } from "../lib/webPush";
import { useLocalOnlyStatus } from "../lib/localOnlyStatus";

interface Props {
  online: boolean;
  onClose: () => void;
  onImportDone: () => void;
  onConnect: () => void;
  /** Close settings and open a tag's page. */
  onOpenTag?: (id: string) => void;
  onOpenNote?: (id: string) => void;
  /** Make a note at the top level of a space and open it (the workspace owns note creation). */
  onNewNoteInSpace?: (spaceId: string) => void;
  /** The tab to open on (default: the list), a feature's page, or the id of a page that moved. */
  initialTab?: SettingsTab | MovedTabId;
}

// SettingsModal is a thin shell: it owns tab state, threads context to the
// registry-driven renderer, and lets each setting live as one entry in
// `settings/registry.tsx`. Adding a new setting = +1 array element.
//
// Both layouts list the same rows (settingsSections): your account first, then
// the TABS in the blocks of LIST_SECTIONS, which have no names. A long tool is
// a step under one of those pages (TabSpec.parent), with a way back to it. A
// feature's own settings are not rows: they are on its page, reached from the
// Features row (`module:<id>`). A search lists the matching settings from every
// page, and for an always-on feature (no switch, no page) one plain row saying
// where to open it; on the desktop the list's rows with no match are faded,
// still usable. Nothing is folded away: a page's order says what is used often.
//
// On the phone (useIsMobile) it is a full-screen, two-level screen: level 1 is
// the list (and the search results), level 2 is one page with a back button.
// Entering level 2 pushes a history entry with the same URL, so the browser /
// Android back gesture returns to level 1. The desktop sidebar is the same list
// beside the open page.
//
// Reference: project_b_scope_substrate.md for the broader B-phase audit
// pattern this aligns with (data-driven over hand-written JSX).
export default function SettingsModal({ online, onClose, onImportDone, onConnect, onOpenTag, onOpenNote, onNewNoteInSpace, initialTab }: Props) {
  // An old id (a link to 「寫作」) opens the page its settings moved to.
  const [requestedTab, setTab] = useState<SettingsTab>(() => (initialTab && resolveSettingsTab(initialTab)) || TABS[0].id);
  const [query, setQuery] = useState("");
  const t = useT();
  const isOwner = useIsOwner();
  const settingsModules = useSettingsModules();
  const phone = useIsMobile();
  // A page for the keyboard (快捷鍵) is not listed on the phone.
  // A page only the owner uses (AI) is not listed for a member, and a link to it opens the first page.
  const listedTabs = TABS.filter((spec) => (!spec.desktopOnly || !phone) && (!spec.ownerOnly || isOwner));
  const tab: SettingsTab = requestedTab.startsWith("module:") || TABS.some((s) => s.id === requestedTab && (!s.ownerOnly || isOwner)) ? requestedTab : TABS[0].id;
  const sections = settingsSections(listedTabs);
  // 「關於」 carries a small 「新」 while there are updates not yet read.
  const aboutIsNew = useUnseenChanges().unseen.length > 0;
  const accountName = useAccountName();
  const accountStatus = useAccountStatus();
  // Phone only: the list (level 1) or one page (level 2). A deep link
  // (openSettings("modules")) opens on level 2.
  const [level, setLevel] = useState<1 | 2>(initialTab ? 2 : 1);
  const [scrollTarget, setScrollTarget] = useState<string | null>(() => (initialTab ? settingsAnchor(initialTab) : null));
  const contentRef = useRef<HTMLDivElement>(null);
  // The page a row of another page led here from (a feature in 功能). Back
  // returns there first; a step opened by a link goes back to the page it belongs to.
  const [returnTab, setReturnTab] = useState<SettingsTab | null>(null);
  const up: SettingsTab | null = returnTab ?? TABS.find((s) => s.id === tab)?.parent ?? null;
  const backToReturnTab = (): boolean => {
    if (!up) return false;
    setTab(up);
    setReturnTab(null);
    return true;
  };
  // Settings is a dialog, and Back answers the newest close request first: level 2 and the page it was opened from
  // are surfaces of their own over the dialog, so one Back steps to the page before, the next to the list, the
  // third closes Settings (a history entry here would never be the one Back reaches).
  useDismiss(() => { setLevel(1); }, phone && level === 2);
  useDismiss(() => { backToReturnTab(); }, phone && level === 2 && up !== null);

  const openTab = (next: SettingsTab) => {
    setTab(next);
    setQuery("");
  };
  /** A page's own row opening another page (ctx.openTab). */
  const openFromPage = (next: SettingsTab) => {
    if (phone && level === 2 && next !== tab && !tab.startsWith("module:")) setReturnTab(tab);
    openTab(next);
  };
  const openCategory = (next: SettingsTab, setting?: string) => {
    setReturnTab(null);
    openTab(next);
    setScrollTarget(setting ?? null);
    setLevel(2);
  };
  const backToList = () => {
    if (backToReturnTab()) return;
    setLevel(1);
  };

  // A search result opened on the phone: bring its setting into view.
  useEffect(() => {
    if (!scrollTarget || level !== 2) return;
    const wrapper = Array.from(contentRef.current?.querySelectorAll<HTMLElement>("[data-setting-id]") ?? [])
      .find((el) => el.dataset.settingId === scrollTarget);
    // A wrapper outside a card draws no box (display: contents); scroll to its first child.
    const target = (wrapper?.firstElementChild as HTMLElement | null) ?? wrapper;
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "start" });
      // The page's picture stays at the top as the page scrolls (.settings-preview is sticky): move the row out from under it.
      const scroller = contentRef.current;
      const preview = scroller?.querySelector<HTMLElement>(".settings-preview");
      if (scroller && preview && !preview.contains(target)) {
        const covered = preview.getBoundingClientRect().bottom - target.getBoundingClientRect().top;
        if (covered > 0) scroller.scrollTop -= covered;
      }
    }
    setScrollTarget(null);
  }, [scrollTarget, level, tab]);
  // Desktop: the open page's row stays in view.
  const sidebarRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const active = sidebarRef.current?.querySelector<HTMLElement>(".settings-nav-item.active");
    if (active && typeof active.scrollIntoView === "function") active.scrollIntoView({ block: "nearest" });
  }, [tab, phone]);
  const openTag = onOpenTag && ((id: string) => { onClose(); onOpenTag(id); });
  const openNote = onOpenNote && ((id: string) => { onClose(); onOpenNote(id); });
  const newNoteInSpace = onNewNoteInSpace && ((spaceId: string) => { onClose(); onNewNoteInSpace(spaceId); });
  // the join-devices rows' `show` reads the server's answer; the owner (the rows are theirs) asks it once and renders again when it comes
  useJoinScreenHere(isOwner);
  // Some rows are listed only when there is something to draw: the server is asked once their page is up, or a search.
  const hasPushReminders = usePushStatus().available;
  const asksPush = query.trim() !== "" || requestedTab === "language";
  useEffect(() => { if (asksPush) void refreshPushStatus(); }, [asksPush]);
  const hasFailedJobs = useFailedDeliveries(online && (query.trim() !== "" || requestedTab === "about")).groups.length > 0;
  const conflicts = useNoteConflicts(online && (query.trim() !== "" || requestedTab === "data")).notes.length;
  // Its row stays once listed: after the last one is kept it still says so.
  const [hasNoteConflicts, setHasNoteConflicts] = useState(false);
  if (conflicts > 0 && !hasNoteConflicts) setHasNoteConflicts(true);
  const canBringNotes = !!useLocalOnlyStatus()?.bringNotes;
  const ctx: SettingContext = { online, onClose, onImportDone, onConnect, openTab: openFromPage, openTag, openNote, newNoteInSpace, phone, hasPushReminders, hasFailedJobs, hasNoteConflicts, canBringNotes };
  const listed = (s: SettingDef) => (!s.show || s.show(ctx)) && (!s.desktopOnly || !phone) && (!s.ownerOnly || isOwner);
  const visible = SETTINGS.filter((s) => listed(s) && listedTabs.some((spec) => spec.id === s.tab));
  const searching = query.trim() !== "";
  const moduleId = tab.startsWith("module:") ? tab.slice("module:".length) : null;
  const spec = TABS.find((s) => s.id === (moduleId ? "modules" : tab)) ?? TABS[0];
  const settingsForTab = visible.filter((s) => s.tab === tab);
  // Matches in list order; a feature's own settings are searchable too,
  // listed under its page (right after the Features row).
  const targets: Array<{ key: SettingsTab; icon: ReactNode; label: string; openHint?: { id: string; text: string } }> = sections.flatMap((section) => section.rows).flatMap((row) => [
    ...[row, ...listedTabs.filter((step) => step.parent === row.id)].map((page) => ({ key: page.id, icon: page.icon, label: page.label })),
    ...(row.id !== "modules" ? [] : [
      ...MODULES.filter(isAlwaysOn).flatMap(({ id, library: { title, Icon } }) => {
        const text = moduleDeclaration(id)?.whereToOpen;
        return text ? [{ key: row.id, icon: <Icon size={16} aria-hidden="true" />, label: title, openHint: { id, text } }] : [];
      }),
      ...settingsModules.map(({ id, title, Icon }) => ({ key: `module:${id}` as const, icon: <Icon size={16} aria-hidden="true" />, label: title })),
    ]),
  ]);
  const results = searching
    ? targets.map((target) => {
      const { key, label, openHint } = target;
      const module = key.startsWith("module:") ? key.slice("module:".length) : null;
      const defs = openHint ? []
        : module
          ? MODULE_SETTINGS.filter((s) => s.moduleId === module && listed(s) && settingMatches(s, query, label, t))
          : visible.filter((s) => s.tab === key && settingMatches(s, query, label, t));
      // An always-on feature is found by its name: its sentence names other things (notes, tags) it is not.
      return { ...target, defs, shown: openHint ? searchMatches([label], query, t) : defs.length > 0 };
    }).filter((r) => r.shown)
    : [];
  // The list's rows that have a match, read off the results (a feature's page is under Features, a step under its page).
  const matchedRows = new Set<string>(results.map(({ key }) =>
    key.startsWith("module:") ? "modules" : TABS.find((s) => s.id === key)?.parent ?? key));
  const noResults = <p className="settings-hint">{t("No settings match “{query}”.", { query: query.trim() })}</p>;

  const categoryBody = (
    searching ? (
      results.length === 0 ? noResults : results.map(({ key, icon, label, defs, openHint }) => openHint ? (
        <div key={openHint.id} className="settings-search-group" data-where-to-open={openHint.id}>
          <h3 className="settings-search-name">{icon}{t(label)}</h3>
          <p className="settings-hint">{t(openHint.text)}</p>
        </div>
      ) : (
        <div key={key} className="settings-search-group">
          <Pressable className="settings-search-tab" onClick={() => openTab(key)}>
            {icon}{t(label)}
          </Pressable>
          <TabBody settings={defs} ctx={ctx} />
        </div>
      ))
    ) : moduleId ? (
      <ModuleSettingsPage id={moduleId} ctx={ctx} />
    ) : (
      <TabBody settings={settingsForTab} ctx={ctx} />
    )
  );

  const searchField = (
    <SearchField className="settings-search" label={t("Search settings…")} value={query} onValueChange={setQuery} />
  );

  /** One row of the list, drawn the same on both layouts: icon (the account's
   *  avatar), name, a 「新」 for unread updates. */
  const listRow = (row: TabSpec, { active, onOpen, chevron }: { active: boolean; onOpen: () => void; chevron: boolean }) => {
    const isAccount = row.id === "account";
    const label = isAccount && accountName ? accountName : t(row.label);
    return (
      <Pressable key={row.id} type="button"
        className={`${phone ? "settings-list-row" : "settings-nav-item"}${isAccount ? " settings-list-row--account" : ""}${active ? " active" : ""}${!phone && searching && !matchedRows.has(row.id) ? " settings-nav-item--no-match" : ""}`}
        aria-current={active ? "page" : undefined}
        aria-label={isAccount && accountName ? `${t(row.label)}: ${accountName}` : undefined}
        data-tab={row.id}
        onClick={onOpen}>
        <span className="settings-list-icon" aria-hidden="true">{isAccount ? <Avatar name={accountName} /> : row.icon}</span>
        <span className="settings-list-label phone-list-text">{label}</span>
        {/* A dot appears only when something needs attention; its name says what. */}
        {isAccount && !accountStatus.ok && <span className="settings-status-dot offline" role="img" aria-label={accountStatus.label} />}
        {row.id === "about" && aboutIsNew && <Chip tone="accent" className="settings-new">{t("New")}</Chip>}
        {chevron && <ChevronRight size={20} className="settings-list-chevron" aria-hidden="true" />}
      </Pressable>
    );
  };

  if (phone) {
    const closeButton = (
      <Pressable type="button" className="settings-header-icon" aria-label={t("Close")} onClick={onClose} {...DISMISS_PROPS}><X size={20} aria-hidden="true" /></Pressable>
    );
    const moduleTitle = moduleId ? featureTitleOf(moduleId) : null;
    const returnSpec = up ? TABS.find((s) => s.id === up) ?? null : null;
    return (
      <Modal label={t("Settings")} className="settings-overlay settings-overlay--phone" onClose={onClose}>
        <div className="settings-modal settings-modal--phone ui-surface--modal" data-level={level}>
          {level === 1 ? (
            <>
              <div className="settings-header">
                <h2 className="settings-title phone-page-title">{t("Settings")}</h2>
                {closeButton}
              </div>
              <div className="settings-phone-scroll">
                {searchField}
                {searching ? (
                  results.length === 0 ? noResults : (
                    <ul className="settings-list" aria-label={t("Search results")}>
                      {results.flatMap(({ key, icon, label, defs, openHint }) => openHint ? [(
                        <li key={openHint.id}>
                          <div className="settings-list-row settings-list-row--note" data-where-to-open={openHint.id}>
                            <span className="settings-list-icon" aria-hidden="true">{icon}</span>
                            <span className="settings-list-text">
                              <span className="settings-list-label phone-list-text">{t(label)}</span>
                              <span className="settings-list-detail phone-small-label">{t(openHint.text)}</span>
                            </span>
                          </div>
                        </li>
                      )] : defs.map((def) => (
                        <li key={def.id} data-result={def.id}>
                          <Pressable type="button" className="settings-list-row" onClick={() => openCategory(key, def.id)}>
                            <span className="settings-list-icon" aria-hidden="true">{icon}</span>
                            <span className="settings-list-text">
                              <span className="settings-list-label phone-list-text">{def.label ? t(def.label) : t(label)}</span>
                              {def.label && <span className="settings-list-detail phone-small-label">{t(label)}</span>}
                            </span>
                            <ChevronRight size={20} className="settings-list-chevron" aria-hidden="true" />
                          </Pressable>
                        </li>
                      )))}
                    </ul>
                  )
                ) : sections.map((section) => (
                  <ul key={section.id} className="settings-list" data-block={section.id}>
                    {section.rows.map((row) => (
                      <li key={row.id}>{listRow(row, { active: false, onOpen: () => openCategory(row.id), chevron: true })}</li>
                    ))}
                  </ul>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="settings-header settings-header--phone-category">
                <Pressable type="button" className="settings-back" aria-label={returnSpec ? t("Back to {title}", { title: t(returnSpec.label) }) : t("Back to Settings")} onClick={backToList}>
                  <ChevronLeft size={20} aria-hidden="true" /><span>{returnSpec ? t(returnSpec.label) : t("Settings")}</span>
                </Pressable>
                <h2 className="settings-title phone-page-title">{moduleTitle ? t(moduleTitle) : t(spec.label)}</h2>
                {closeButton}
              </div>
              <div className="settings-content" ref={contentRef}>
                {categoryBody}
              </div>
            </>
          )}
        </div>
      </Modal>
    );
  }

  return (
    <Modal label={t("Settings")} className="settings-overlay" onClose={onClose}>
      <div className="settings-modal ui-surface--modal">
        <div className="settings-header">
          <span className="settings-title">{t("Settings")}</span>
          <Button variant="icon" size="sm" aria-label={t("Close")} onClick={onClose} {...DISMISS_PROPS}><X size={16} /></Button>
        </div>

        <div className="settings-body">
          <nav className="settings-sidebar" ref={sidebarRef} data-searching={searching || undefined}>
            {searchField}
            {sections.map((section) => (
              <div key={section.id} className="settings-nav-group" data-block={section.id}>
                {section.rows.map((row) => listRow(row, {
                  active: !searching && (tab === row.id || spec.parent === row.id || (moduleId !== null && row.id === "modules")),
                  onOpen: () => openTab(row.id),
                  chevron: false,
                }))}
              </div>
            ))}
          </nav>

          <div className="settings-content" ref={contentRef}>
            {!searching && spec.parent && (
              <Button variant="ghost" size="sm" className="settings-step-back" onClick={backToList}
                aria-label={t("Back to {title}", { title: t(TABS.find((s) => s.id === spec.parent)!.label) })}>
                <ChevronLeft size={16} aria-hidden="true" />{t(TABS.find((s) => s.id === spec.parent)!.label)}
              </Button>
            )}
            {categoryBody}
          </div>
        </div>
      </div>
    </Modal>
  );
}

