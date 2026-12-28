import { Suspense, type ComponentProps, type ReactNode } from "react";
import { PaneReading, PaneSide } from "../../hooks/usePageScrollRestore";
import type { useSplitView } from "../../hooks/useSplitView";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { PaneCommandsActive } from "../../lib/paneCommands";
import type { SplitFit } from "../../lib/paneWidths";
import RegionErrorBoundary from "../RegionErrorBoundary";
import QuoteToOther from "./QuoteToOther";
import SplitDivider from "./SplitDivider";
import SplitPane from "./SplitPane";

const PaneBoard = lazyWithReload(() => import("./PaneBoard"));

type Props = Pick<ComponentProps<typeof SplitPane>, "target" | "home" | "outlet" | "noteActions" | "refresh" | "openTagsOverview" | "openWikilink"> & {
  board?: Omit<ComponentProps<typeof PaneBoard>, "refresh" | "open" | "openNote" | "id" | "onClickWikilink">;
  view: ReturnType<typeof useSplitView>;
  fit: SplitFit;
  inspector: ReactNode;
  inspectorId?: string;
};

/** Load the second page and the controls shared by both pages only when they fit. */
export default function SplitPages({ view, fit, board, inspector, inspectorId, ...pane }: Props) {
  const { target } = pane;
  const openNote = (id: string) => view.openRight({ kind: "note", id, tab: "content" });
  const destination = () => view.linkDestination("right");
  const canvas = target.kind === "note" && target.tab === "canvas" && board && (
    <PaneBoard {...board} key={target.id} id={target.id} refresh={pane.refresh}
      openNote={openNote}
      onClickWikilink={(label, fromId) => void pane.openWikilink(label, null, { id: fromId }, undefined, { openNote: destination() })}
      open={id => { if (id) view.openRight({ kind: "note", id, tab: "canvas" }); }} />
  );
  return (
    <>
      <SplitDivider fit={fit} swapped={view.swapped} />
      <PaneCommandsActive.Provider value={!!view.activeRight}>
        <PaneReading.Provider value={view.placeB}><PaneSide.Provider value="B">
          <Suspense fallback={<aside className="split-pane" />}>
            <SplitPane {...pane} board={canvas} swapped={view.swapped}
              destination={destination} onChangeTarget={view.openRight} />
          </Suspense>
        </PaneSide.Provider></PaneReading.Provider>
      </PaneCommandsActive.Provider>
      {fit.inspector > 0 && <div className="split-inspector">
        <RegionErrorBoundary region="inspector" resetKeys={[inspectorId]}>{inspector}</RegionErrorBoundary>
      </div>}
      <QuoteToOther left={view.left} right={target} />
    </>
  );
}
