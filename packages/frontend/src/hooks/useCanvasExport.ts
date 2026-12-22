import { useEffect, useRef, useState } from "react";
import { addToast, useMembershipGated, useWorkspaceId, getActiveCanvas, getEdges, getNodes, getOpenWorkspaceId, isMembershipGated } from "../lib/appStore";
import { prepareCanvasExport } from "../lib/canvasExport";
import { writeErrors } from "../lib/data";
import { downloadBlob } from "../lib/download";
import { useBoardPane } from "./useBoardPane";

/** One pending download per open board; late reads cannot download or report
 * errors after leaving that board, workspace, or readable-content lifetime. */
export function useCanvasExport() {
  const { pane, canvas } = useBoardPane();
  const canvasId = canvas?.id;
  const workspaceId = useWorkspaceId();
  const membershipGated = useMembershipGated();
  const lifetime = useRef({ active: true });
  const pending = useRef(false);
  const [isExporting, setIsExporting] = useState(false);
  useEffect(() => {
    const scope = { active: true };
    lifetime.current = scope;
    pending.current = false;
    setIsExporting(false);
    return () => { scope.active = false; };
  }, [canvasId, workspaceId, membershipGated]);

  async function exportBoard() {
    const board = pane ? pane.current() : getActiveCanvas();
    if (pending.current || isMembershipGated() || !board) return;
    const startWorkspaceId = getOpenWorkspaceId();
    const scope = lifetime.current;
    const current = () => {
      return scope.active && lifetime.current === scope && !isMembershipGated()
        && (pane ? pane.current() : getActiveCanvas())?.id === board.id && getOpenWorkspaceId() === startWorkspaceId;
    };
    pending.current = true;
    setIsExporting(true);
    try {
      const prepared = await prepareCanvasExport(board, getNodes(), getEdges());
      if (!current()) return;
      if (prepared.ink) {
        const { canvasArchive } = await import("../lib/canvasArchive");
        const zip = await canvasArchive({ ...prepared, ink: prepared.ink });
        if (!current()) return;
        downloadBlob(zip, prepared.archiveName);
      } else {
        downloadBlob(new Blob([JSON.stringify(prepared.canvas, null, 2)], { type: "application/json" }), prepared.filename);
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
