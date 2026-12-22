import { useMemo } from "react";
import { useCanvasImported, useModuleFilter } from "../../hooks/useModuleFilter";
import type { ViewOwner } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { useOwnerViews } from "../../lib/ownerViews";
import { buildViewTabs } from "../../lib/viewTabs";
import { hiddenNoteViewLayouts } from "../../modules";

/** The tabs of one page, as the tab row shows them. `owner` null: no page. */
export function useOwnerTabs(owner: ViewOwner | null, opts: { earnsWhiteboard: boolean; canManage: boolean; activeKey: string; retiredBoard?: boolean }) {
  const t = useT();
  const canvasImported = useCanvasImported();
  const hiddenLayouts = useHiddenLayouts(owner?.kind ?? "node");
  const { views, status, contentRemovable } = useOwnerViews(owner);
  const { earnsWhiteboard, canManage, activeKey, retiredBoard } = opts;
  const tabs = useMemo(() => buildViewTabs({
    views, canvasImported, canManage, earnsWhiteboard, activeKey, retiredBoard, ownerKind: owner?.kind, contentRemovable,
    // A tag has no 「內容」: its first tab is the list of its tagged notes.
    contentName: owner?.kind === "tag" ? t("List") : t("Content"), whiteboardName: t("Canvas"), hiddenLayouts,
  }), [views, canvasImported, canManage, earnsWhiteboard, activeKey, retiredBoard, owner?.kind, contentRemovable, t, hiddenLayouts]);
  return { views, status, tabs };
}

/** The note-view layouts whose tab is not shown (modules hiddenNoteViewLayouts). */
export function useHiddenLayouts(ownerKind: "tag" | "node"): ReadonlySet<string> {
  const on = useModuleFilter();
  return useMemo(
    () => hiddenNoteViewLayouts(on, ownerKind),
    [on, ownerKind],
  );
}
