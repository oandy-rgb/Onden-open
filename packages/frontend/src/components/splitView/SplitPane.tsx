import { useEffect, type ComponentProps, type ReactNode } from "react";
import { usePageVersions } from "../../hooks/usePageVersions";
import { useOnline, useTagRows, useAllNodes } from "../../lib/appStore";
import { dataSync } from "../../lib/data";
import { nodeNeedsBody } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { displayTitle } from "../../lib/noteLabel";
import { nodeIndexOf } from "../../lib/nodeIndex";
import { CANVAS_TAB, CONTENT_TAB } from "../../lib/viewTabs";
import type { PaneTarget } from "../../lib/splitView";
import { viewLabel } from "../../hooks/shellNavigation";
import { usePaneSize } from "../../hooks/usePaneSize";
import { NoteTabActions, type NoteActionsWiring } from "../WiredNoteActions";
import { ViewTabs, ViewStripBar, ViewStripProvider, useViewStripHost, useViewOwner } from "../viewTabs";
import EmptyState from "../EmptyState";
import { PaneEditor, PaneView, type FunctionPageProps } from "../workspace";
import type { useOverviewMode } from "../../hooks/useOverviewMode";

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
  const online = useOnline();
  const node = nodeIndexOf(nodes).get(target.id) ?? null;
  // A large workspace keeps bodies out of memory (lib/slimMode.ts) and hydrates only the left's note:
  // the right one is fetched here, or it would read as a title over nothing. Like the first pane, the device's
  // copy is read even offline; the fetch is tried again when the connection comes back.
  const missingId = node && nodeNeedsBody(node) ? node.id : null;
  useEffect(() => { if (missingId) void dataSync.hydrateNode(missingId); }, [missingId, online]);
  // A tag can also have a readable body. As in useWorkspaceFocus, the catalog
  // decides which page and view tabs to show, independently of that body.
  const tag = tags?.find((g) => g.id === target.id) ?? null;
  const info = useViewOwner(node, tag);
  const activeKey = target.tab;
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
          onOpenCanvas={id => onChangeTarget({ kind: "note", id, tab: CANVAS_TAB })}
          onOpenWikilink={(label, targetId, blockId) => void openWikilink(label, targetId, node.id, blockId, destination())} />
      </div>
    );
  }

  return (
    <PaneFrame name={name} swapped={swapped} noteId={target.kind === "note" ? target.id : undefined}>
      <ViewStripProvider value={strip.slots}>
        <ViewStripBar toolsRef={strip.toolsRef} moreRef={strip.moreRef} page={{ target, name, atLeft: swapped === true }}>
          {info && (
            <ViewTabs opposite={swapped ? "right" : "left"} owner={info.owner} activeKey={activeKey} earnsWhiteboard={info.hasBoard} retiredBoard={info.retiredBoard}
              canManage={info.canManage} fields={info.fields} onSelect={selectTab} />
          )}
        </ViewStripBar>
        {node && !tag && activeKey !== CONTENT_TAB && noteActions && (
          <NoteTabActions node={node} wiring={noteActions} nodeVersions={versions} onSelectNode={follow} />
        )}
        <div className="split-pane-body">
          <PaneView owner={info} tag={tag} activeKey={activeKey} onOpenNote={follow} onOpenView={selectTab}
            refresh={refresh} openTagsOverview={openTagsOverview}>{body}</PaneView>
        </div>
      </ViewStripProvider>
    </PaneFrame>
  );
}
