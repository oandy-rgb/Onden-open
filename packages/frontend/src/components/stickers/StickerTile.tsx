// One sticker in a grid of them: its thumbnail and name, and the gestures on it — a tap places it (or, in 「選取」, picks it), a long press (touch) or
// a right click (mouse) opens its menu, and a mouse can drag it onto the page (a phone's sheet covers half the page, so touch has no drag).
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Check, Image as ImageIcon, Star } from "lucide-react";
import type { Sticker } from "@onden/contract";
import type { StickerArt } from "@onden/markdown/ink";
import { placeableSticker, pressedOnScreen } from "../../lib/ink";
import { StickerArtView } from "../page";
import { capturePointer, DRAG_SLOP_PX } from "../../lib/pointerDrag";
import { HOLD_MS, HOLD_SLOP } from "../../lib/touchHold";
import { useAppSchemeMode } from "../../hooks/useAppSchemeMode";
import { stickerLabel } from "../../lib/stickerPanelModel";
import { classNames } from "../../lib/utils";
import { Pressable } from "../ui";
import "./StickerTile.css";

export type ClientPoint = { x: number; y: number };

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
  /** A mouse drag is allowed (not on a phone, not for a blocked or deleted sticker). */
  draggable: boolean;
  /** A tap opens the menu (the recently deleted ones, and Settings, where nothing is placed) instead of calling `onTap`. */
  tapMenu?: boolean;
  onTap: () => void;
  /** A long press or right click; none for a sticker that has no menu. */
  onMenu?: (at: ClientPoint) => void;
  /** A drag from the tile was let go at this point (outside the panel). */
  onDrop: (at: ClientPoint) => void;
  /** The drag is over / is over. */
  onDragging: (dragging: boolean) => void;
};

export default function StickerTile({ label, art, favourite, blocked, picking, picked, draggable, tapMenu, onTap, onMenu, onDrop, onDragging }: Props) {
  const dark = useAppSchemeMode() === "dark";
  const press = useRef<{ x: number; y: number; touch: boolean; timer: ReturnType<typeof setTimeout> | null; held: boolean; dragged: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const swallowClick = useRef(false);
  useEffect(() => () => { if (press.current?.timer) clearTimeout(press.current.timer); }, []);

  const end = () => {
    if (press.current?.timer) clearTimeout(press.current.timer);
    press.current = null;
    setDragging(false);
    onDragging(false);
  };

  const down = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const touch = pressedOnScreen(e);
    const state = { x: e.clientX, y: e.clientY, touch, timer: null as ReturnType<typeof setTimeout> | null, held: false, dragged: false };
    if (touch) state.timer = setTimeout(() => { state.held = true; if (!onMenu) return; swallowClick.current = true; onMenu({ x: state.x, y: state.y }); }, HOLD_MS);
    press.current = state;
    if (!touch && draggable) capturePointer(e.currentTarget, e.pointerId);
  };
  const move = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (!p) return;
    const moved = Math.hypot(e.clientX - p.x, e.clientY - p.y);
    if (p.touch) { if (moved > HOLD_SLOP && p.timer) { clearTimeout(p.timer); p.timer = null; } return; }
    if (draggable && moved > DRAG_SLOP_PX && !p.dragged) { p.dragged = true; setDragging(true); onDragging(true); }
  };
  const up = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const p = press.current;
    if (p?.dragged) { swallowClick.current = true; onDrop({ x: e.clientX, y: e.clientY }); }
    end();
  };

  return (
    <Pressable
      type="button"
      className={classNames("sticker-tile", blocked && "sticker-tile--blocked", picked && "sticker-tile--picked", dragging && "sticker-tile--dragging")}
      data-sticker-tile
      aria-label={label}
      aria-pressed={picking ? picked : undefined}
      aria-haspopup={tapMenu ? "menu" : undefined}
      aria-disabled={blocked ? true : undefined}
      title={blocked ?? label}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={end}
      onContextMenu={(e) => { e.preventDefault(); if (!press.current?.held) onMenu?.({ x: e.clientX, y: e.clientY }); }}
      onClick={(e) => {
        if (swallowClick.current) { swallowClick.current = false; return; }
        if (!tapMenu) return onTap();
        const r = e.currentTarget.getBoundingClientRect();
        onMenu?.({ x: r.left + r.width / 2, y: r.bottom });
      }}
    >
      <span className="sticker-tile-art">
        {art ? <StickerArtView art={art} dark={dark} /> : <span className="sticker-tile-missing"><ImageIcon size={24} aria-hidden="true" /></span>}
      </span>
      <span className="sticker-tile-name">{label}</span>
      {favourite && <Star className="sticker-tile-star" size={12} aria-hidden="true" />}
      {picking && <span className="sticker-tile-check" aria-hidden="true">{picked && <Check size={12} />}</span>}
    </Pressable>
  );
}

/** One of the person's own stickers: its lines and the pictures this device has (one that is not here is a grey box). */
export function SavedStickerTile({ sticker, ...rest }: Omit<Props, "label" | "art" | "favourite"> & { sticker: Sticker }) {
  const art = useMemo(() => placeableSticker(sticker).made()?.art ?? null, [sticker.content]); // eslint-disable-line react-hooks/exhaustive-deps -- drawn from its content only
  return <StickerTile label={stickerLabel(sticker)} art={art} favourite={sticker.favourite} {...rest} />;
}
