import { useCallback, useSyncExternalStore, useState, type ReactNode } from "react";
import { useNode } from "../../lib/appStore";
import { canvasWriter } from "../../lib/data";
import "../../lib/boardWriter";
import { BoardPane } from "../../hooks/useBoardPane";
import { useBoardWorkspace } from "../../hooks/useBoardWorkspace";
import type { CtxMenu } from "../../lib/ctxMenu";
import { useNodeSelection } from "../../hooks/useNodeSelection";
import KnowledgeWorkspace, { type KnowledgeWorkspaceProps } from "../KnowledgeWorkspace";

type Props = Pick<Parameters<typeof useBoardWorkspace>[0], "refresh" | "createNodeRaw" | "assignToGroup" | "graphView"> & {
  onClickWikilink: KnowledgeWorkspaceProps["onClickWikilink"];
  arrange: KnowledgeWorkspaceProps["arrange"];
  renderMenu: (props: { menu: CtxMenu; onClose: () => void; openNote: (id: string) => void; board: ReturnType<typeof useBoardWorkspace> }) => ReactNode;
  id: string;
  openNote: (id: string) => void;
  open: (id: string | null) => void;
};

export default function PaneBoard(props: Props) {
  const [selectedId, select] = useState<string | null>(null);
  const subscribe = useCallback((notify: () => void) => canvasWriter.observeBoard(props.id, notify), [props.id]);
  const current = useCallback(() => canvasWriter.boardSnapshot(props.id), [props.id]);
  const canvas = useSyncExternalStore(subscribe, current, () => null);
  return <BoardPane.Provider value={{ canvas, selectedId, current, open: props.open }}>
    {canvas && <BoardSurface {...props} selectedId={selectedId} select={select} />}
  </BoardPane.Provider>;
}

function BoardSurface({ id, openNote, selectedId, select, ...props }: Props & { selectedId: string | null; select: (id: string | null) => void }) {
  const selectedNode = useNode(selectedId);
  const menus = useNodeSelection();
  const controller = useBoardWorkspace({ ...props, menus,
    ui: { mode: "notes", notesView: "canvas", setNotesView: () => {} },
    focus: { selectedNode: selectedNode ?? null, openBoardId: id, openNote, selectInWorkspace: select,
      settleCardRemoval: (_, removed) => { if (removed === selectedId) select(null); } },
  });
  return <><KnowledgeWorkspace arrange={props.arrange} board={controller.board} actions={controller.actions} mobileView="graph" onClickWikilink={props.onClickWikilink} />
    {menus.ctxMenu && props.renderMenu({ menu: menus.ctxMenu, onClose: () => menus.setCtxMenu(null), openNote, board: controller })}
  </>;
}
