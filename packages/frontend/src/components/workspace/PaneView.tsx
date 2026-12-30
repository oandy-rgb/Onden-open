import { Suspense, type ComponentProps, type ReactNode } from "react";
import { TAG_NODE_TYPE } from "@onden/markdown/contract";
import type { Tag } from "../../lib/api";
import { useAllNodes, useOnline, useTagRows } from "../../lib/appStore";
import { useCapabilities } from "../../lib/capabilities";
import { nodeActions } from "../../lib/data";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { CANVAS_TAB, CONTENT_TAB } from "../../lib/viewTabs";
import { viewLabel } from "../../hooks/shellNavigation";
import { useT } from "../../lib/i18n";
import { PanePageContext } from "../../lib/moduleAddress";
import type { PaneTarget } from "../../lib/splitView";
import SecondaryLensOutlet from "../SecondaryLensOutlet";
import { OwnerViewPane, ViewStripBar, usePhonePage, type ViewOwnerInfo } from "../viewTabs";

const TagPage = lazyWithReload(() => import("../tagPage"));

export type FunctionPageProps = Omit<ComponentProps<typeof SecondaryLensOutlet>, "mode" | "selectedNodeId"> & {
  page: Extract<PaneTarget, { kind: "page" }>;
  /** No drag handle while the page is alone. */
  atLeft?: boolean;
  /** Only nested addresses need a destination. The outer page owns the window address. */
  change?: (target: PaneTarget) => void;
};

type OwnerProps = {
  owner: ViewOwnerInfo | null;
  tag: Tag | null;
  activeKey: string;
  onOpenNote: (id: string) => void;
  onOpenView: (key: string) => void;
  openTagsOverview?: () => void;
  refresh: () => Promise<void>;
  children: ReactNode;
};

/** A tag can have a readable body and saved views. The selected tab wins,
 * then the tag catalogue, before the host's editor or board. */
export default function PaneView(props: FunctionPageProps | OwnerProps) {
  const phone = usePhonePage();
  if ("page" in props) return <FunctionPage {...props} />;
  const { owner, tag, activeKey, onOpenNote, onOpenView, refresh } = props;
  // A phone's tag page keeps its title and ⋯ on the table and board tabs too; a computer's view draws only the name.
  if (activeKey === CANVAS_TAB) return props.children;
  if (owner && activeKey !== CONTENT_TAB) {
    return <OwnerViewPane info={owner} viewId={activeKey} onOpenNote={onOpenNote} onOpenView={onOpenView} onSaved={refresh}
      head={phone && tag ? <TagContent headOnly tag={tag} onOpenNote={onOpenNote} refresh={refresh} openTagsOverview={props.openTagsOverview} /> : undefined} />;
  }
  if (!tag) return props.children;
  return <TagContent tag={tag} onOpenNote={onOpenNote} refresh={refresh} openTagsOverview={props.openTagsOverview} />;
}

function TagContent({ tag, onOpenNote, refresh, openTagsOverview, headOnly }: Pick<OwnerProps, "onOpenNote" | "refresh" | "openTagsOverview"> & { tag: Tag; headOnly?: boolean }) {
  const nodes = useAllNodes();
  const tags = useTagRows();
  const online = useOnline();
  const { canEdit } = useCapabilities(online);
  return (
    <Suspense fallback={<div className="lazy-loading-pane" />}>
      <TagPage headOnly={headOnly} tag={tag} online={online} nodes={nodes} allTags={tags ?? []} onSaved={refresh}
        onOpenNode={onOpenNote} onOpenTagsOverview={openTagsOverview} onDeleteNode={nodeActions.delete}
        canManage={canEdit({ node_type: TAG_NODE_TYPE, space_id: null })} />
    </Suspense>
  );
}

/** Both hosts keep the same page mounted when its position changes. */
function FunctionPage({ page, atLeft, change, ...outlet }: FunctionPageProps) {
  const t = useT();
  const content = <SecondaryLensOutlet {...outlet} mode={page.mode} selectedNodeId={page.nodeId ?? null} />;
  return (
    <>
      {atLeft !== undefined && <ViewStripBar page={{ target: page, name: t(viewLabel(page.mode)), atLeft }} />}
      {change ? (
        <PanePageContext.Provider value={{ page, change }}>
          <div className="split-pane-body" data-function-page>{content}</div>
        </PanePageContext.Provider>
      ) : content}
    </>
  );
}
