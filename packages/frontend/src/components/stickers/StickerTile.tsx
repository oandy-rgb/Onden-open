// One sticker in a grid of them: its thumbnail and name, and the gestures on it. A tap places it (or, in 「選取」, picks it). A finger or pen that holds it
// lifts it: moved, it is carried onto the page; let go in place, its menu opens. A mouse carries it by dragging and opens the menu with a right click.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { Check, Image as ImageIcon, Star } from "lucide-react";
import type { Sticker } from "@onden/contract";
import type { StickerArt } from "@onden/markdown/ink";
import { placeableSticker } from "../../lib/ink";
import { StickerArtView } from "../page";
import { closestAtPoint, trackPointerDrag, type PointerDragRun } from "../../lib/pointerDragSession";
import { createTouchPressGuard, holdSurface, pressedOnScreen } from "../../lib/touchHold";
import { useAppSchemeMode } from "../../hooks/useAppSchemeMode";
import { stickerLabel } from "../../lib/stickerPanelModel";
import { classNames } from "../../lib/utils";
import { layerClass, Pressable, TopLayerPortal } from "../ui";
import "./StickerTile.css";

export type ClientPoint = { x: number; y: number };
/** What a carried sticker is over: the page (let go = placed), or the strip its panel folded into, `data-sticker-home` (let go = nothing happens). */
export type CarriedOver = "page" | "panel";

/** The size it is carried at where the host does not say how large it lands. */
const CARRIED_SIZE = { w: 96, h: 96 };

type Props = {
  label: string;
  /** What it will look like placed; null when this version cannot draw it. */
  art: StickerArt | null;
  favourite?: boolean;
  /** Why it cannot be placed here (the words shown when it is pressed), or null. */
  blocked: string | null;
  /** 「選取」 mode: a tap picks instead of placing, and `picked` shows. */
  picking: boolean;
  picked: boolean;
  /** It can be carried onto the page (not a blocked or deleted one). */
  draggable: boolean;
  /** A tap opens the menu (the recently deleted ones, and Settings, where nothing is placed) instead of calling `onTap`. */
  tapMenu?: boolean;
  onTap: () => void;
  /** A hold let go in place, or a right click; none for a sticker that has no menu. */
  onMenu?: (at: ClientPoint) => void;
  /** How large it will be on the page, in screen px: it is carried at that size. None where that is not known. */
  landingSize?: (art: StickerArt) => { w: number; h: number } | null;
  /** It was let go over the page, at this point. */
  onDrop?: (at: ClientPoint) => void;
  /** It is being carried, over this; null: it was let go. `cancel` puts it back with nothing placed. */
  onCarry?: (over: CarriedOver | null, cancel: () => void) => void;
};

export default function StickerTile({ label, art, favourite, blocked, picking, picked, draggable, tapMenu, onTap, onMenu, landingSize, onDrop, onCarry }: Props) {
  const dark = useAppSchemeMode() === "dark";
  const [guard] = useState(createTouchPressGuard);
  const [lifted, setLifted] = useState(false);
  const [carried, setCarried] = useState<(ClientPoint & { over: CarriedOver; size: { w: number; h: number } }) | null>(null);
  const run = useRef<PointerDragRun | null>(null);
  useEffect(() => () => run.current?.cancel(), []);

  const down = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const touch = pressedOnScreen(e);
    if (!draggable && !(touch && onMenu)) return;
    let over: CarriedOver | null = null;
    const size = (draggable && art && landingSize?.(art)) || CARRIED_SIZE;
    const cancel = () => run.current?.cancel();
    const settle = () => { run.current = null; setLifted(false); setCarried(null); if (over) onCarry?.(null, cancel); };
    const overAt = (x: number, y: number): CarriedOver => (closestAtPoint(x, y, "[data-sticker-home]") ? "panel" : "page");
    run.current = trackPointerDrag(e, {
      hold: true,
      guard,
      onLift: () => setLifted(true),
      onDrag: (x, y) => {
        if (!draggable) return;
        const next = overAt(x, y);
        setCarried({ x, y, over: next, size });
        if (next !== over) { over = next; onCarry?.(next, cancel); }
      },
      onEnd: (x, y, dragged) => {
        const placed = dragged && draggable && overAt(x, y) === "page";
        settle();
        if (placed) onDrop?.({ x, y });
        // With no menu to open, a slow tap is still a tap (its click was swallowed with the hold).
        else if (touch && !dragged) { if (onMenu) onMenu({ x, y }); else onTap(); }
      },
      onCancel: settle,
    });
  };

  return (
    <>
    <Pressable
      ref={holdSurface}
      type="button"
      className={classNames("sticker-tile", blocked && "sticker-tile--blocked", picked && "sticker-tile--picked", lifted && "sticker-tile--lifted", carried && "sticker-tile--carried")}
      data-sticker-tile
      aria-label={label}
      aria-pressed={picking ? picked : undefined}
      aria-haspopup={tapMenu ? "menu" : undefined}
      aria-disabled={blocked ? true : undefined}
      title={blocked ?? label}
      onPointerDown={down}
      onContextMenu={(e) => { if (guard.swallow(e)) return; e.preventDefault(); onMenu?.({ x: e.clientX, y: e.clientY }); }}
      onClick={(e) => {
        if (!tapMenu) return onTap();
        const r = e.currentTarget.getBoundingClientRect();
        onMenu?.({ x: r.left + r.width / 2, y: r.bottom });
      }}
    >
      <span className="sticker-tile-art">
        {art ? <StickerArtView art={art} dark={dark} /> : <span className="sticker-tile-missing"><ImageIcon size={24} aria-hidden="true" /></span>}
      </span>
      {(tapMenu || !art) && <span className="sticker-tile-name">{label}</span>}
      {favourite && <Star className="sticker-tile-star" size={12} aria-hidden="true" />}
      {picking && <span className="sticker-tile-check" aria-hidden="true">{picked && <Check size={12} />}</span>}
    </Pressable>
    {carried && art && (
      <TopLayerPortal>
        <div className={classNames(layerClass.fixed, "sticker-carried", carried.over === "panel" && "sticker-carried--home")} data-sticker-carried aria-hidden="true"
          style={{ "--x": `${carried.x}px`, "--y": `${carried.y}px`, "--w": `${carried.size.w}px`, "--h": `${carried.size.h}px` } as CSSProperties}><StickerArtView art={art} dark={dark} /></div>
      </TopLayerPortal>
    )}
    </>
  );
}

/** One of the person's own stickers: its lines and the pictures this device has (one that is not here is a grey box). */
export function SavedStickerTile({ sticker, ...rest }: Omit<Props, "label" | "art" | "favourite"> & { sticker: Sticker }) {
  const art = useMemo(() => placeableSticker(sticker).made()?.art ?? null, [sticker.content]); // eslint-disable-line react-hooks/exhaustive-deps -- drawn from its content only
  return <StickerTile label={stickerLabel(sticker)} art={art} favourite={sticker.favourite} {...rest} />;
}
