// The 「貼紙」 button of a handwriting page's and a board's toolbar (not in ⋯), and the panel it opens. Only the button, its open state and the palette's way in
// are here (they are in the boot bundle); the panel and everything it needs (placement, popover, sheet, data) load on the first press (StickerPanel.tsx).
// `onPlace` is the host's own paste (usePageClipboard.placeClip, useBoardClipboard.placeClip): the panel hands it the clip to put on the page.
import { PaneCommandsActive } from "../../lib/paneCommands";
import { useContext, Suspense, useEffect, useState } from "react";
import { Sticker } from "lucide-react";
import { useT } from "../../lib/i18n";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { registerStickerPanelOpener } from "../../lib/stickerPanelRequest";
import type { PlaceSurface } from "../../lib/ink";
import { Pressable } from "../ui";
import type { PlaceSticker } from "./StickerPanel";

const StickerPanel = lazyWithReload(() => import("./StickerPanel"));

type Props = { surface: PlaceSurface; onPlace: PlaceSticker; className?: string };

export default function StickerPanelButton({ surface, onPlace, className = "ink-tool-btn" }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const active = useContext(PaneCommandsActive);
  if (!active && open) setOpen(false);
  useEffect(() => {
    if (!active) return;
    return registerStickerPanelOpener(() => setOpen(true));
  }, [active]);
  const label = t("Stickers");
  return (
    <>
      <Pressable ref={setAnchor} type="button" className={open ? `${className} active` : className} data-sticker-panel-button aria-haspopup="dialog" aria-expanded={open}
        aria-label={label} title={label} onClick={() => setOpen((on) => !on)}>
        <Sticker size={16} />
      </Pressable>
      {open && (
        <Suspense fallback={null}>
          <StickerPanel surface={surface} anchor={anchor} onClose={() => setOpen(false)} onPlace={onPlace} />
        </Suspense>
      )}
    </>
  );
}
