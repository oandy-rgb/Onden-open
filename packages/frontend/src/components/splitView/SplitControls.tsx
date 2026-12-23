import { ArrowLeftRight, X } from "lucide-react";
import { viewLabel } from "../../hooks/shellNavigation";
import { useAllNodes, useTagRows } from "../../lib/appStore";
import { useT } from "../../lib/i18n";
import { nodeIndexOf } from "../../lib/nodeIndex";
import { displayTitle } from "../../lib/noteLabel";
import type { PaneTarget } from "../../lib/splitView";
import { Button, keepFocus } from "../ui";

/** The controls both pages share. ✕ closes `page`, the one in use (hooks/useSplitView), and says its name. */
export default function SplitControls({ page, onSwap, onClose }: { page: PaneTarget | null; onSwap: () => void; onClose: () => void }) {
  const t = useT();
  const nodes = useAllNodes();
  const tags = useTagRows();
  const name = page?.kind === "page" ? t(viewLabel(page.mode))
    : tags?.find((tag) => tag.id === page?.id)?.name ?? displayTitle(page && nodeIndexOf(nodes).get(page.id)?.title);
  const close = t("Close {name}", { name });
  return (
    <div className="topbar-pane-switch topbar-desktop-only">
      <Button data-pane-swap variant="icon" size="sm" aria-label={t("Swap sides")} title={t("Swap sides")} onMouseDown={keepFocus} onClick={onSwap}>
        <ArrowLeftRight size={16} aria-hidden="true" />
      </Button>
      <Button data-pane-close variant="icon" size="sm" aria-label={close} title={close} onMouseDown={keepFocus} onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </Button>
    </div>
  );
}
