import { Suspense, useEffect } from "react";
import { backgroundWrite } from "../../lib/data";
import { addToast } from "../../lib/appStore";
import { boardMissingMessage } from "../BoardCodeMissing";
import { useBoardCodeMissing, useBoardControllerReady } from "../../hooks/boardController";
import type { useNodeCreation } from "../../hooks/useNodeCreation";
import type { useNodeSelection } from "../../hooks/useNodeSelection";
import ContextMenu from "../ContextMenu";
import type { CtxMenu } from "../../lib/ctxMenu";

type Props = {
  board?: ReturnType<typeof useBoardControllerReady>;
  menu: CtxMenu;
  onClose: () => void;
  openNote: (id: string) => void;
  rename: Pick<ReturnType<typeof useNodeSelection>, "setRenamingNodeId" | "setRenameDraft">;
  creation: Pick<ReturnType<typeof useNodeCreation>, "createPointer" | "deletePointer" | "create">;
};

/** The one right-click menu (sidebar rows, board cards, the board itself,
 *  arrows), rendered outside the mode branches so it works in all modes. The
 *  menu runs a note's own actions itself (lib/data's nodeActions); this binds
 *  what only the shell has: navigation, the rename form, the board and pins. */
export default function WorkspaceContextMenu(props: Props) {
  const missing = useBoardCodeMissing();
  if (props.board) return <BoundMenu {...props} board={props.board} />;
  if (missing) return <NoMenu onClose={props.onClose} />;
  // Its own Suspense: see BoardScreen.
  return <Suspense fallback={null}><ShellMenu {...props} /></Suspense>;
}

// Without the board's code the menu cannot open: say why, rather than nothing happening.
function NoMenu({ onClose }: Pick<Props, "onClose">) {
  useEffect(() => { addToast(boardMissingMessage(), "info"); onClose(); }, [onClose]);
  return null;
}

function ShellMenu(props: Props) {
  const board = useBoardControllerReady();
  return <BoundMenu {...props} board={board} />;
}

function BoundMenu({ menu, onClose, openNote, rename, creation, board }: Required<Props>) {
  return (
    <ContextMenu
      menu={menu}
      onClose={onClose}
      onSelectNode={openNote}
      onStartRename={(id, title) => { rename.setRenamingNodeId(id); rename.setRenameDraft(title); }}
      onRemoveFromCanvas={board.removeCanvasCard}
      onCenterBoard={board.centerBoardOn}
      onSetNodeColor={backgroundWrite(board.setNodeColor)}
      onCreateInside={(kindId, parentId, start) => void creation.create(kindId, { parentId, start })}
      onCreatePointer={(targetId, parentId) => void creation.createPointer(targetId, parentId)}
      onDeletePointer={(pointerId) => void creation.deletePointer(pointerId)}
      onCreateAt={backgroundWrite(board.createCardAt)}
    />
  );
}
