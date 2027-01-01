import { Suspense, type ComponentProps } from "react";
import { useSidebarTagPrefs } from "../../hooks/useSidebarTagPrefs";
import { useAllNodes, useHomeNoteId, useTagRows, useTaskRows } from "../../lib/appStore";
import { lazyWithReload } from "../../lib/lazyWithReload";

const HomeStart = lazyWithReload(() => import("../HomeStart"));
const OverviewEditorHost = lazyWithReload(() => import("../OverviewEditorHost"), { floats: false });

type HomeActions = Pick<ComponentProps<typeof HomeStart>,
  "onOpenNode" | "onOpenTagView" | "onOpenToday" | "onSetTodayMood" | "onOpenModule">;

function Home({ homeNodeId, ...actions }: HomeActions & { homeNodeId: string }) {
  const nodes = useAllNodes();
  const tags = useTagRows() ?? [];
  const tasks = useTaskRows();
  const { pinned } = useSidebarTagPrefs();
  return <HomeStart {...actions} homeNodeId={homeNodeId} nodes={nodes} tasks={tasks}
    allTags={tags} pinnedTags={tags.filter(tag => pinned.includes(tag.id))} />;
}

type Props = ComponentProps<typeof OverviewEditorHost> & { home: HomeActions };

/** Both panes show the home strip above the editable body. The editor host
 * alone subscribes to the draft, so typing never refreshes the strip. */
export default function PaneEditor({ home, ...editor }: Props) {
  const homeId = useHomeNoteId(editor.paneNode);
  return (
    <Suspense fallback={<div className="lazy-loading-pane" data-text-away />}>
      {homeId && <Home {...home} homeNodeId={homeId} />}
      <OverviewEditorHost {...editor} />
    </Suspense>
  );
}
