import { useEffect, useRef, useState } from "react";
import { addToast, madeBetweenChecks, isNoteGone, useWorkspaceId, getActiveCanvas, getEdges, getNodes, getOpenWorkspaceId, isMembershipGated } from "../lib/appStore";
import { prepareCanvasExport } from "../lib/canvasExport";
import { writeErrors } from "../lib/data";
import { downloadBlob } from "../lib/download";
import { t } from "../lib/i18n";
import { useBoardPane } from "./useBoardPane";

/** One pending download per open board; late reads cannot download or report
 * errors after leaving that board or workspace. A membership check only delays
 * the download: the file is prepared again from what is readable afterwards. */
export function useCanvasExport() {
  const { pane, canvas } = useBoardPane();
  const canvasId = canvas?.id;
  const workspaceId = useWorkspaceId();
  const lifetime = useRef({ active: true });
  const pending = useRef(false);
  const [isExporting, setIsExporting] = useState(false);
  useEffect(() => {
    const scope = { active: true };
    lifetime.current = scope;
    pending.current = false;
    setIsExporting(false);
    return () => { scope.active = false; };
  }, [canvasId, workspaceId]);

  async function exportBoard() {
    const board = pane ? pane.current() : getActiveCanvas();
    if (pending.current || isMembershipGated() || !board) return;
    const startWorkspaceId = getOpenWorkspaceId();
    const scope = lifetime.current;
    const shownBoard = () => (pane ? pane.current() : getActiveCanvas());
    const current = () => scope.active && lifetime.current === scope
      && shownBoard()?.id === board.id && getOpenWorkspaceId() === startWorkspaceId;
    /** The file, ready to hand over: every await happens here, so the download itself is immediate. */
    const prepare = async (): Promise<() => void> => {
      const prepared = await prepareCanvasExport(shownBoard() ?? board, getNodes(), getEdges());
      if (!prepared.ink) {
        const blob = new Blob([JSON.stringify(prepared.canvas, null, 2)], { type: "application/json" });
        return () => downloadBlob(blob, prepared.filename);
      }
      const { canvasArchive } = await import("../lib/canvasArchive");
      const zip = await canvasArchive({ ...prepared, ink: prepared.ink });
      return () => downloadBlob(zip, prepared.archiveName);
    };
    pending.current = true;
    setIsExporting(true);
    try {
      const file = await madeBetweenChecks(prepare, current);
      if (file) file.made();
      // Not merely left: the board itself is gone from this workspace (deleted, or access to it taken back).
      else if (getOpenWorkspaceId() === startWorkspaceId && isNoteGone(board.id)) {
        addToast(t("This board is no longer available, so nothing was exported."), "error");
      }
    } catch (error) {
      if (current()) writeErrors.report(error, addToast);
    } finally {
      if (scope.active && lifetime.current === scope) {
        pending.current = false;
        setIsExporting(false);
      }
    }
  }

  return { exportBoard, isExporting };
}
