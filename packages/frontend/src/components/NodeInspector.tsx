import { Suspense, memo, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { Plus } from "lucide-react";
import type { AttrWriteHandlers } from "./NoteTagCards";
import type { ContentNode } from "../lib/api";
import { useOnline } from "../lib/appStore";
import { useCapabilities } from "../lib/capabilities";
import "./OverviewEditor.css";
import "./InfoTagsTab.css";
import "./NoteMargin.css";
import "./infoFunctions";
import { useT } from "../lib/i18n";
import { initialInfoTab, pickedInfoTab, type InfoTab } from "../lib/infoPanel";
import { PREFS, getPref, setPref } from "../lib/prefs";
import { classNames } from "../lib/utils";
import InfoTagsTab from "./InfoTagsTab";
import NoteMargin from "./NoteMargin";
import NoteActionList from "./NoteActionList";
import NoteInfoSheet from "./NoteInfoSheet";
import { useNoteFunctions } from "../hooks/useNoteFunctions";
import { useAiEnabled } from "../hooks/useModuleFilter";
import { useIsMobile } from "../hooks/useIsMobile";
import { useNoteSwitchList } from "./NoteSwitches";
import type { NoteCommand, NoteFunctionNav } from "../modules";
import { PaneResizer, Pressable, Tab, TabList } from "./ui";
import EmptyState from "./EmptyState";
import { lazyWithReload } from "../lib/lazyWithReload";
import { aiLabel } from "../lib/actorLabel";

// The 「AI」 tab is loaded when it is opened: its code never reaches the app's first load.
const InfoAiTab = lazyWithReload(() => import("./infoAi"));

// The right panel of the notes page: 「有關」 (NoteMargin: what the workspace says about this note; its ＋ is what can
// be done with it) and 「AI」 (ask about the note: components/infoAi). A phone draws the same panel as a bottom sheet
// over the note (`sheet`, opened by the header's 「資訊」).
// Store data is self-sourced and BuilderApp's callbacks are identity-stable, so
// the memoized inspector skips renders for unrelated BuilderApp state (palette
// typing, dialogs, context menus).
type Props = AttrWriteHandlers & {
  node: ContentNode | null;
  /** Open a note or a tag page from the panel. */
  onSelectNode: (id: string) => void;
  /** Open a note on the other side, keeping this one. Absent where there is no side by side. */
  onOpenBeside?: (id: string) => void;
  /** Reload app data after a property is generalized into a tag's schema. */
  onTagsChanged?: () => void | Promise<void>;
  /** 「完整關係」: open the graph page centred on a note. */
  onOpenFullRelations?: (id: string) => void;
  /** Honor the saved desktop visibility preference. */
  collapsed?: boolean;
  /** The panel is on screen (the shell keeps it mounted and hides it with a class): off it, nothing is worked out.
   *  「有關」 reads the whole workspace, and the shell re-renders this panel on every save. */
  onScreen?: boolean;
  /** The note's text is not on screen (another page, a board): only its tags, no tabs. */
  noHeadings?: boolean;
  /** Run a module's command on the open note (a button under the ＋). */
  onRunNoteCommand?: (command: NoteCommand) => void;
  /** Where a sentence's names lead (the Schedule page, a whiteboard). */
  functionNav?: Omit<NoteFunctionNav, "openNote" | "showContent">;
  /** Drawn as a phone's bottom sheet over the note; the value closes it (×, dragged down, Back, a followed link). */
  sheet?: () => void;
};

const NO_RUN = () => {};
const readPickedTab = (): InfoTab | null => pickedInfoTab(getPref(PREFS.infoPanelTab));
const NO_NAV: NonNullable<Props["functionNav"]> = { setMode: () => {}, openCanvas: () => {} };

function NodeInspector({
  node,
  onSelectNode, onOpenBeside,
  onAttrUpsert, onAttrRemove, onTagsChanged, onOpenFullRelations,
  collapsed = false,
  onScreen = true,
  noHeadings = false,
  onRunNoteCommand,
  functionNav = NO_NAV,
  sheet,
}: Props) {
  const t = useT();
  // On a phone only the sheet shows the panel; its AI tab is beside the header's own AI panel (NotePhoneAiHost).
  const phone = useIsMobile();
  const aiOn = useAiEnabled() && (!phone || !!sheet);
  const online = useOnline();
  // A viewer (or only a viewer of the note's space) reads the fields only.
  const canEdit = useCapabilities(online).canEdit(node);
  const [picked, setPicked] = useState<InfoTab | null>(readPickedTab);
  const [addingFor, setAddingFor] = useState<string | null>(null);
  // 「有關」 is about the note on screen: not on a board's card.
  const marginNode = noHeadings || collapsed || !onScreen ? null : node;
  // A followed link leaves the sheet first: it belongs to the note it was opened on. At once (flushSync), so that
  // where Back is a history entry (hooks/useEscapeKey) the sheet's is already leaving when the link adds the next page.
  const openNote = useMemo(() => (sheet ? (id: string) => { flushSync(sheet); onSelectNode(id); } : onSelectNode), [sheet, onSelectNode]);
  const nav = useMemo<NoteFunctionNav>(() => ({ ...functionNav, openNote, showContent: sheet }), [functionNav, openNote, sheet]);
  const { rows, tasksStatus } = useNoteFunctions(marginNode, nav, onRunNoteCommand ?? NO_RUN);
  const switches = useNoteSwitchList(marginNode, canEdit);

  // The shell's Info button owns visibility, including legacy collapsed state.
  if (collapsed) return null;

  if (!node) {
    return sheet ? null : (
      <aside className="overview-activity">
        <PaneResizer side="inspector" />
        <EmptyState size="inline" className="ov-panel-empty--center" title={t("Select a node to see details")} />
      </aside>
    );
  }

  const tab = initialInfoTab(picked, aiOn);
  const tabs = aiOn ? ["related", "ai"] as const : ["related"] as const;
  // The phone's sheet already says 「資訊」 in its header: one tab under it would only repeat it, so the ＋ moves up there.
  const tabRow = !noHeadings && (!sheet || tabs.length > 1);
  const adding = addingFor === node.id;
  const pick = (next: InfoTab) => { setPicked(next); setPref(PREFS.infoPanelTab, next); };
  const labels: Record<InfoTab, string> = { related: t("Related"), ai: aiLabel() };

  const add = (
    <Pressable type="button" className="note-margin-add tap-target" aria-expanded={adding} aria-label={t("Actions for this note")} title={t("Actions for this note")} onClick={() => setAddingFor(adding ? null : node.id)}>
      <Plus size={16} aria-hidden="true" />
    </Pressable>
  );
  const actions = adding && marginNode && <NoteActionList node={node} rows={rows} onOpenFullRelations={onOpenFullRelations ?? openNote} />;
  const margin = marginNode && (
    <NoteMargin node={node} canEdit={canEdit} rows={rows} tasksStatus={tasksStatus} switches={switches} onOpen={openNote} onOpenBeside={onOpenBeside}
      onAttrUpsert={onAttrUpsert} onAttrRemove={onAttrRemove} onTagsChanged={onTagsChanged} />
  );

  const content = (
    <>
      {(tabRow || actions) && (
        <div className="info-panel-tabs note-margin-bar">
          {tabRow && <TabList className="note-margin-tablist" label={t("Info")}>
            {tabs.map((id) => (
              <Tab
                key={id}
                id={`info-tab-${id}`}
                selected={tab === id}
                controls="info-panel-body"
                className={classNames("info-panel-tab phone-control-text", tab === id && "is-active")}
                data-label={labels[id]}
                onClick={() => pick(id)}
              >{labels[id]}</Tab>
            ))}
          </TabList>}
          {tabRow && add}
          {/* In the stuck row, so the list is on screen wherever the panel is scrolled to when ＋ is pressed. */}
          {actions}
        </div>
      )}
      <div className="ov-inspector-details info-panel-body" id="info-panel-body" role={tabRow ? "tabpanel" : undefined} aria-labelledby={tabRow ? `info-tab-${tab}` : undefined}>
        {noHeadings ? (
          <InfoTagsTab key={node.id} node={node} canEdit={canEdit} onOpen={openNote} onAttrUpsert={onAttrUpsert} onAttrRemove={onAttrRemove}
            onTagsChanged={onTagsChanged} whenEmpty={<p className="info-panel-quiet">{t("This note has no tags or fields.")}</p>} />
        ) : tab === "ai" ? (
          <Suspense fallback={<p className="info-panel-quiet">{t("Loading…")}</p>}><InfoAiTab key={node.id} node={node} onSelectNode={openNote} /></Suspense>
        ) : margin}
      </div>
    </>
  );
  const panelClass = classNames("info-panel", tab === "ai" && !noHeadings && "info-panel--ai");

  if (sheet) return <NoteInfoSheet noteId={node.id} className={panelClass} onClose={sheet} actions={noHeadings || tabRow ? undefined : add}>{content}</NoteInfoSheet>;

  return (
    <aside data-note-id={node.id} className={classNames("overview-activity", panelClass)}>
      <PaneResizer side="inspector" />
      {content}
    </aside>
  );
}

export default memo(NodeInspector);
