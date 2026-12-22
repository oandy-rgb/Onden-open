import { ArrowLeftRight, X } from "lucide-react";
import { useT } from "../../lib/i18n";
import { Button, keepFocus } from "../ui";

/** Swapping only rearranges the two pages, so ✕ always closes the second one: the left page while swapped. */
export default function SplitControls({ swapped, onSwap, onClose }: { swapped?: boolean; onSwap: () => void; onClose: () => void }) {
  const t = useT();
  const close = swapped ? t("Close the left side") : t("Close the right side");
  return (
    <div className="topbar-pane-switch topbar-desktop-only">
      <Button data-pane-swap variant="icon" size="sm" aria-label={t("Swap sides")} title={t("Swap sides")} onMouseDown={keepFocus} onClick={onSwap}>
        <ArrowLeftRight size={16} aria-hidden="true" />
      </Button>
      <Button variant="icon" size="sm" aria-label={close} title={close} onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </Button>
    </div>
  );
}
