// The 「貼紙」 button of a handwriting page's and a board's toolbar (not in ⋯), and the panel it opens. The panel's code loads on the first press.
// `onPlace` is the host's own paste of a sticker's content (usePageClipboard, useBoardClipboard): the button only opens the panel and says what to place.
import { Suspense, useEffect, useRef, useState } from "react";
import { Sticker } from "lucide-react";
import { useT } from "../../lib/i18n";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { BREAKPOINT_PX } from "../../lib/mediaQuery";
import { registerStickerPanelOpener } from "../../lib/stickerPanelRequest";
import type { PlaceSurface } from "../../lib/ink";
import { Pressable, usePopover } from "../ui";
import type { PlaceSticker } from "./StickerPanel";

const StickerPanel = lazyWithReload(() => import("./StickerPanel"));

type Props = { surface: PlaceSurface; onPlace: PlaceSticker; className?: string };

export default function StickerPanelButton({ surface, onPlace, className = "ink-tool-btn" }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // A page or board as narrow as a phone's screen gets the bottom sheet, one wider the panel beside the button. Read from the page's own box when the
  // panel opens (not the window's: a narrow split pane on a desktop is as cramped), so a tablet turned narrow gets the sheet on its next open.
  const [phone, setPhone] = useState(false);
  const holdOpen = useRef(false);
  const pop = usePopover<HTMLButtonElement>({ open: open && !phone, onClose: () => { if (!holdOpen.current) setOpen(false); }, placement: "bottom-end" });
  const show = () => {
    const width = pop.anchor.current?.closest(".ink-note, .canvas-ink-layer")?.getBoundingClientRect().width ?? 0;
    setPhone(width > 0 && width <= BREAKPOINT_PX.phone);
    setOpen(true);
  };
  const showRef = useRef(show);
  showRef.current = show;
  useEffect(() => registerStickerPanelOpener(() => showRef.current()), []);
  const label = t("Stickers");
  return (
    <>
      <Pressable ref={pop.anchor} type="button" className={open ? `${className} active` : className} data-sticker-panel-button aria-haspopup="dialog" aria-expanded={open}
        aria-label={label} title={label} onClick={() => (open ? setOpen(false) : show())}>
        <Sticker size={16} />
      </Pressable>
      {open && (
        <Suspense fallback={null}>
          <StickerPanel surface={surface} phone={phone} pop={pop} onClose={() => setOpen(false)} onPlace={onPlace} holdOpen={holdOpen} />
        </Suspense>
      )}
    </>
  );
}
