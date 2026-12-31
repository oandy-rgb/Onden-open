import { Suspense, type ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { useNode } from "../../lib/appStore";
import { NOTE_VIEW_MODULES } from "../../modules";
import RegionErrorBoundary from "../RegionErrorBoundary";
import EmptyState from "../EmptyState";
import { useDrawnViewLayout } from "./useOwnerTabs";
import type { ViewOwnerInfo } from "./useViewOwner";
import "./ViewTabs.css";

/** The page, or what the open view tab draws in its place from the note itself (「簡報」, 「手寫」). A tab this version
 *  cannot draw (a newer app made it) says so. Every tab but the whiteboard goes through here, so `fallback` (the page
 *  itself) stays mounted while the tab row moves from a tab that is not drawn to the first one. */
export default function OwnerViewPane({ info, viewId, onOpenNote, fallback }: {
  info: ViewOwnerInfo | null;
  viewId: string;
  onOpenNote: (id: string) => void;
  fallback: ReactNode;
}) {
  const t = useT();
  const layout = useDrawnViewLayout(info?.owner ?? null, viewId);
  const node = useNode(info?.owner.kind === "node" ? info.owner.id : null) ?? null;
  if (!info || !layout) return fallback;
  const { owner, canManage } = info;
  const noteView = node ? NOTE_VIEW_MODULES.find((mod) => mod.id === layout) : undefined;
  if (noteView && node) {
    const { Pane } = noteView.noteView;
    return (
      <section className={`view-pane view-pane-note${noteView.noteView.fillsHeight ? " view-pane-fill" : ""}`} aria-label={t("Views of {name}", { name: owner.name })}>
        <RegionErrorBoundary region="note-view" resetKeys={[owner.id, viewId]}>
          <Suspense fallback={null}><Pane node={node} canEdit={canManage} onOpenNode={onOpenNote} /></Suspense>
        </RegionErrorBoundary>
      </section>
    );
  }
  return (
    <section className="view-pane" aria-label={t("Views of {name}", { name: owner.name })}>
      {node && <EmptyState size="inline" title={t("This version of Onden cannot show this tab.")} />}
    </section>
  );
}
