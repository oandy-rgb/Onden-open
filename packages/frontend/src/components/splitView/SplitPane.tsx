import { type ComponentProps, type ReactNode } from "react";
import { usePageVersions } from "../../hooks/usePageVersions";
import { useTagRows, useAllNodes } from "../../lib/appStore";
import { useT } from "../../lib/i18n";
import { displayTitle } from "../../lib/noteLabel";
import { nodeIndexOf } from "../../lib/nodeIndex";
import { CANVAS_TAB } from "../../lib/viewTabs";
import type { PaneTarget } from "../../lib/splitView";
import { viewLabel } from "../../hooks/shellNavigation";
import { usePaneSize } from "../../hooks/usePaneSize";
import { NoteTabActions, type NoteActionsWiring } from "../WiredNoteActions";
import { ViewTabs, ViewStripBar, ViewStripProvider, useDrawnViewLayout, useViewStripHost, useViewOwner } from "../viewTabs";
import EmptyState from "../EmptyState";
import { PaneEditor, PaneView, type FunctionPageProps } from "../workspace";
import type { useOverviewMode } from "../../hooks/useOverviewMode";
import { useShownBodies } from "../../hooks/useShownBodies";

type OutletProps = Pick<FunctionPageProps, "refresh" | "dueSoon" | "openModule">;

type Props = {
  board?: ReactNode;
  home: Pick<ComponentProps<typeof PaneEditor>["home"], "onOpenToday" | "onSetTodayMood">;
  target: PaneTarget;
  swapped?: boolean;
  outlet: OutletProps;
  openWikilink: ReturnType<typeof useOverviewMode>["openWikilink"];
  openTagsOverview?: () => void;
  destination: () => (id: string) => void;
  /** The note's view in this pane changed. */
  onChangeTarget: (target: PaneTarget) => void;
  noteActions?: NoteActionsWiring;
  refresh: () => Promise<void>;
};

function PaneFrame({ name, swapped, noteId, children }: { name: string; swapped?: boolean; noteId?: string; children: ReactNode }) {
  const t = useT();
  const pane = usePaneSize(false);
  return (
    <aside ref={pane.ref} data-pane-size={pane.size} className="split-pane" data-pane-note={noteId} aria-label={swapped ? name : t("Right side: {name}", { name })} data-split-side="right" data-pane-id="B">
      {children}
    </aside>
  );
}

export default function SplitPane({ target, outlet, ...props }: Props) {
  const t = useT();
  if (target.kind === "note") return <PaneNote {...props} openModule={outlet.openModule} target={target} />;
  const follow = (id: string) => props.destination()(id);
  return (
    <PaneFrame name={t(viewLabel(target.mode))} swapped={props.swapped}>
      <PaneView {...outlet} page={target} change={props.onChangeTarget} atLeft={!!props.swapped}
        moduleTarget={null} onImmersiveChange={() => {}} onOpenNote={follow} onOpenNoteFromAgenda={follow} />
    </PaneFrame>
  );
}

type NoteProps = Omit<Props, "target" | "outlet"> & Pick<OutletProps, "openModule"> & { target: Extract<PaneTarget, { kind: "note" }> };

function PaneNote({ target, home, openModule, board, swapped, openWikilink, openTagsOverview, destination, onChangeTarget, noteActions, refresh }: NoteProps) {
  const t = useT();
  const nodes = useAllNodes();
  const tags = useTagRows();
  const node = nodeIndexOf(nodes).get(target.id) ?? null;
  // The right pane's note is read here (the first pane reads only its own), or it would be a title over nothing.
  useShownBodies([target.id]);
  // A tag can also have a readable body. As in useWorkspaceFocus, the catalog
  // decides which page and view tabs to show, independently of that body.
  const tag = tags?.find((g) => g.id === target.id) ?? null;
  const info = useViewOwner(node, tag);
  const activeKey = target.tab;
  // The editor is the body unless the board or a drawn view tab is; its header then has the note's ⋯.
  const drawnView = useDrawnViewLayout(info?.owner ?? null, activeKey);
  const selectTab = (tab: string) => onChangeTarget({ ...target, tab });
  const strip = useViewStripHost(true);
  const versions = usePageVersions(node);
  const name = info?.owner.name ?? displayTitle(node?.title);
  const follow = (id: string) => destination()(id);
  let body: ReactNode;
  if (!node && !tag) {
    body = <EmptyState variant="notFound" size="inline" title={t("This note is no longer available.")} />;
  } else if (target.tab === CANVAS_TAB) {
    body = <div className="split-board">{board}</div>;
  } else if (node) {
    body = (
      <div className="split-pane-text" data-split-text>
        <PaneEditor key={node.id} paneNode={node}
          home={{ ...home, onOpenNode: follow, onOpenTagView: follow, onOpenModule: openModule }}
          noteActions={noteActions} nodeVersions={versions} onCreateFirst={() => {}} onFollowLink={follow}
          onOpenWikilink={(label, targetId, blockId) => void openWikilink(label, targetId, node, blockId, { openNote: destination() })} />
      </div>
    );
  }

  return (
    <PaneFrame name={name} swapped={swapped} noteId={target.kind === "note" ? target.id : undefined}>
      <ViewStripProvider value={strip.slots}>
        <ViewStripBar toolsRef={strip.toolsRef} moreRef={strip.moreRef} page={{ target, name, atLeft: swapped === true }}>
          {info && (
            <ViewTabs opposite={swapped ? "right" : "left"} owner={info.owner} activeKey={activeKey} earnsWhiteboard={info.hasBoard} retiredBoard={info.retiredBoard}
              canManage={info.canManage} onSelect={selectTab} />
          )}
        </ViewStripBar>
        {node && !tag && (activeKey === CANVAS_TAB || drawnView) && noteActions && (
          <NoteTabActions node={node} wiring={noteActions} nodeVersions={versions} onSelectNode={follow} />
        )}
        <div className="split-pane-body">
          <PaneView owner={info} tag={tag} activeKey={activeKey} onOpenNote={follow}
            refresh={refresh} openTagsOverview={openTagsOverview}>{body}</PaneView>
        </div>
      </ViewStripProvider>
    </PaneFrame>
  );
}
