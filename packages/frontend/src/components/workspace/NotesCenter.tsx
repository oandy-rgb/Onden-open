import { Suspense, type ComponentProps, type ReactNode } from "react";
import PaneEditor from "./PaneEditor";
import { activeTabKey } from "../../lib/viewTabs";
import PaneView from "./PaneView";
import type { ModuleTarget } from "../../modules";
import { shellFeatureModule } from "../../lib/shellFeatures";
import type { useOverviewMode } from "../../hooks/useOverviewMode";
import type { NotesView } from "../../hooks/useUiMode";
import type { useWorkspaceFocus } from "../../hooks/useWorkspaceFocus";
import ModuleNotImported from "../ModuleNotImported";
import { useViewOwner } from "../viewTabs";
import type OverviewEditorHostComponent from "../OverviewEditorHost";
import { isRetiredBoardKind } from "../../lib/whiteboardNote";
import type { CreateFn } from "../../hooks/useNodeCreation";

type Props = {
  notesView: NotesView;
  /** The open saved-view tab (a view id) of the focused note or tag, in the editor lens. */
  viewTab: string | null;
  /** The board (canvas / graph) view, built by the shell. */
  board: ReactNode;
  focus: Pick<ReturnType<typeof useWorkspaceFocus>,
    "selectedNode" | "selectedTag" | "pageNode" | "pageTag" | "selectTab" | "openNote" | "followLink" | "showBoardInLens" | "openTag" | "openBoardId">;
  overview: Pick<ReturnType<typeof useOverviewMode>, "nodeVersions" | "openWikilink" | "overviewSelectedNode">;
  noteActions: ComponentProps<typeof OverviewEditorHostComponent>["noteActions"];
  /** Opens (or creates) today's note. */
  openDailyNote: () => Promise<unknown>;
  /** The one create entry (hooks/useNodeCreation): the empty note pane starts a note through it. */
  create: CreateFn;
  setTodayMood: (mood: string) => Promise<void>;
  openModule: (id: string, target?: ModuleTarget) => void;
  canvasImported: boolean;
  refresh: () => Promise<void>;
  /** The Tags page (a tag page's 「全部標籤」). */
  openTagsOverview?: () => void;
};

/** The notes workspace's center pane: the focused node in its lens. */
export default function NotesCenter({
  notesView, viewTab, board, focus, overview, noteActions,
  openDailyNote, create, setTodayMood,
  openModule, canvasImported, refresh, openTagsOverview,
}: Props) {
  const { selectedNode, selectedTag, openNote, openTag } = focus;
  const { nodeVersions } = overview;
  const viewOwner = useViewOwner(focus.pageNode, focus.pageTag);

  if (!canvasImported && selectedNode && isRetiredBoardKind(selectedNode)) {
    // A canvas note while the whiteboard is not imported: say so (its board
    // is kept) instead of opening it as a note.
    return (
      <ModuleNotImported moduleId={shellFeatureModule("whiteboard")} />
    );
  }
  return (
    <PaneView owner={viewOwner} tag={selectedTag} activeKey={activeTabKey({ lens: notesView, viewTab })}
      onOpenNote={openNote} onOpenView={focus.selectTab} refresh={refresh} openTagsOverview={openTagsOverview}>
      {notesView === "editor" && focus.openBoardId === null ? (
        <PaneEditor
          home={{ onOpenNode: openNote, onOpenTagView: openTag, onOpenModule: openModule,
            onOpenToday: () => void openDailyNote(), onSetTodayMood: setTodayMood }}
          onOpenWikilink={(label, targetId, blockId) => void overview.openWikilink(label, targetId, overview.overviewSelectedNode, blockId)}
          onCreateFirst={create}
          onFollowLink={focus.followLink}
          onOpenCanvas={focus.showBoardInLens}
          nodeVersions={nodeVersions}
          noteActions={noteActions}
        />
      ) : <Suspense fallback={<div className="lazy-loading-pane" />}>{board}</Suspense>}
    </PaneView>
  );
}
