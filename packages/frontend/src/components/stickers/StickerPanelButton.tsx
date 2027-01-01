// The 「貼紙」 button of a handwriting page's and a board's toolbar (not in ⋯), and the panel it opens. Only the button, its open state and the palette's way in
// are here (they are in the boot bundle); the panel and everything it needs (placement, popover, sheet, data) load on the first press (StickerPanel.tsx).
// `onPlace` is how the host places one (PlaceSticker). 改名 offered by 「存成貼紙」's notice also opens from here (the button outlives the frame).
import { PaneCommandsActive } from "../../lib/paneCommands";
import { useContext, Suspense, useEffect, useRef, useState } from "react";
import { Sticker } from "lucide-react";
import { useT } from "../../lib/i18n";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { registerStickerPanelOpener, registerStickerRenamer, type StickerRename } from "../../lib/stickerPanelRequest";
import type { PlaceSurface } from "../../lib/ink";
import { Pressable } from "../ui";
import type { LandingSize, PlaceSticker } from "./StickerPanel";

const StickerPanel = lazyWithReload(() => import("./StickerPanel"), { floats: true });
const StickerRenameDialog = lazyWithReload(() => import("./StickerRenameDialog"), { floats: true });

type Props = { surface: PlaceSurface; onPlace: PlaceSticker; landingSize?: LandingSize; className?: string };

export default function StickerPanelButton({ surface, onPlace, landingSize, className = "ink-tool-btn" }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const active = useContext(PaneCommandsActive);
  if (!active && open) setOpen(false);
  const [rename, setRename] = useState<StickerRename | null>(null);
  // The tab the panel was on, so opening it again shows the same one.
  const tab = useRef<string | null>(null);
  useEffect(() => {
    if (!active) return;
    const stops = [registerStickerPanelOpener(() => setOpen(true)), registerStickerRenamer(setRename)];
    return () => { for (const stop of stops) stop(); };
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
          <StickerPanel surface={surface} anchor={anchor} onClose={() => setOpen(false)} onPlace={onPlace} landingSize={landingSize} tabMemory={tab} />
        </Suspense>
      )}
      {rename && (
        <Suspense fallback={null}>
          <StickerRenameDialog sticker={rename} onClose={() => setRename(null)} />
        </Suspense>
      )}
    </>
  );
}
