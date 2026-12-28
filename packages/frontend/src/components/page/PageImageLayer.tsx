import { Ellipsis, ImageOff, RotateCw, Trash2 } from "lucide-react";
import {
  useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent,
} from "react";
import { mediaSrc } from "@onden/markdown";
import { isPageSticker, type PageImage, type PageImagesDoc } from "@onden/markdown/page-images";
import { canSplitSticker, readStickerArt, stickerHasEdge } from "@onden/markdown/ink";
import { getApiBase } from "../../lib/api";
import { isEscapeKey, isImeComposing } from "../../lib/keys";
import { useT } from "../../lib/i18n";
import { classNames } from "../../lib/utils";
import { actionsPlace, handleShifts, moved, resizedTurned, turnToward, useOnScreen, type Corner, type PageImagesController, type Rect } from "../../lib/pageImages";
import { isPrimaryPress } from "../../lib/pageText";
import "./PageImageLayer.css";
import { capturePointer, DRAG_SLOP_PX } from "../../lib/pointerDrag";
import { observeSize } from "../../lib/observeSize";
import { Img, Menu, MenuItem, Pressable, usePopover, type PopoverState } from "../ui";
import StickerArtView from "./StickerArtView";

// The pictures of one page. The page supplies only: its key, how wide it is in
// page units, and where to put the layer. Pictures are stored in page units
// (@onden/markdown/page-images) and drawn at the page's current size.
//
// A picture lies UNDER the pen strokes (the ink canvases sit over the paper),
// but its handles must be reachable, so the layer comes in two parts that read
// the same controller:
//   part="art"       the pictures themselves, inside the paper, under the ink;
//   part="controls"  an invisible box over each picture, its outline, four
//                    corner handles, the turn handle and the delete button,
//                    over the ink — while the Hand (select) tool is on
//                    (`mode="select"`), or, under any tool, for the sticker
//                    just placed (controller.hold) until it is let go.
// A press on a picture moves it (pen, finger or mouse alike); a corner resizes
// it and keeps its proportions; the handle under it turns it; Delete removes
// it; Esc lets go. Saving and the undo stack are the controller's.
//
// A placed sticker (`art`) is a picture here like any other; only what is drawn
// differs (StickerArtView), and it has a 「⋯」 menu to turn it into strokes.

export type PageImageMode = "view" | "select";

type Props = {
  controller: PageImagesController;
  /** The controller's document (usePageImagesController): re-renders on change. */
  doc: PageImagesDoc;
  pageKey: string;
  /** Page units across the page's full width. */
  pageWidth: number;
  part: "art" | "controls";
  mode?: PageImageMode;
  /** CSS px per page unit, when it cannot be measured (tests). */
  scale?: number;
  /** Turns a placed sticker into strokes (「拆成筆跡」); absent: not offered. */
  onSplit?: (pageKey: string, id: string) => void;
  /** Turns a placed sticker's white edge on or off; absent: not offered. */
  onEdge?: (pageKey: string, id: string, on: boolean) => void;
};

const px = (n: number) => `${n}px`;
const NUDGE = 10;
const CORNERS: readonly Corner[] = ["nw", "ne", "sw", "se"];

/** CSS px per page unit of the layer's own box (it fills the page), and how
 *  long the page is so far in page units (Infinity when it cannot be measured). */
function useScale(rootRef: React.RefObject<HTMLElement | null>, pageWidth: number, fixed: number | undefined): { scale: number; pageHeight: number } {
  const [measured, setMeasured] = useState({ scale: 1, pageHeight: Infinity });
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || fixed !== undefined) return;
    const measure = () => {
      if (root.clientWidth <= 0) return;
      const scale = root.clientWidth / pageWidth;
      setMeasured({ scale, pageHeight: root.clientHeight > 0 ? root.clientHeight / scale : Infinity });
    };
    measure();
    return observeSize(root, measure);
  }, [rootRef, pageWidth, fixed]);
  return fixed === undefined ? measured : { scale: fixed, pageHeight: Infinity };
}

export default function PageImageLayer({ controller, doc, pageKey, pageWidth, part, mode = "view", scale: scaleProp, onSplit, onEdge }: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const { scale, pageHeight } = useScale(rootRef, pageWidth, scaleProp);
  const images = doc.pages[pageKey]?.images ?? [];
  const handOn = part === "controls" && mode === "select" && !controller.readOnly;
  const selection = useSyncExternalStore(controller.subscribe, controller.getSelection);
  const heldHere = part === "controls" && !controller.readOnly && selection?.pageKey === pageKey && controller.isHeld();
  const shown = handOn ? images : heldHere ? images.filter((image) => image.id === selection.id) : [];
  const onScreen = useOnScreen(rootRef, selection?.pageKey === pageKey && shown.some((image) => image.id === selection.id));

  // Leaving the Hand tool lets go of the picture (not of one just placed, which never needed it).
  useEffect(() => { if (part === "controls" && !handOn && !controller.isHeld()) controller.clearSelection(); }, [part, handOn, controller]);

  if (images.length === 0) return <div ref={rootRef} className={`page-image-layer page-image-layer--${part}`} aria-hidden="true" />;
  return (
    <div ref={rootRef} className={`page-image-layer page-image-layer--${part}`} data-page-images-page={pageKey} data-page-images-part={part}>
      {part === "art"
        ? images.map((image) => <PictureView key={image.id} image={image} scale={scale} />)
        : shown.map((image) => (
          <PictureHandles
            key={image.id}
            image={image}
            pageKey={pageKey}
            pageWidth={pageWidth}
            pageHeight={pageHeight}
            scale={scale}
            onScreen={onScreen}
            selected={selection?.pageKey === pageKey && selection.id === image.id}
            controller={controller}
            onSplit={onSplit}
            onEdge={onEdge}
          />
        ))}
    </div>
  );
}

function PictureView({ image, scale }: { image: PageImage; scale: number }) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  const sticker = isPageSticker(image);
  const art = useMemo(() => (image.art ? readStickerArt(image.art) : null), [image.art]);
  const src = sticker ? "" : mediaSrc(image.src, { apiBase: getApiBase() });
  useEffect(() => { setFailed(false); }, [src]);
  const missing = sticker ? !art : failed || !src;
  return (
    <div className={classNames("page-image", missing && "page-image--missing")} style={{ "--pi-left": px(image.x * scale), "--pi-top": px(image.y * scale), "--pi-width": px(image.w * scale), "--pi-height": px(image.h * scale), "--pi-rot": `${image.rot ?? 0}deg` } as CSSProperties} data-page-image={image.id} data-page-sticker={sticker || undefined}>
      {missing
        ? <span className="page-image-missing"><ImageOff size={20} aria-hidden="true" /><span>{image.alt || t("Picture")}</span></span>
        : art ? <span className="page-image-sticker" role="img" aria-label={image.alt || t("Sticker")}><StickerArtView art={art} edge={stickerHasEdge(image) ? { w: image.w, h: image.h } : undefined} /></span>
          : <Img src={src} alt={image.alt} draggable={false} onError={() => setFailed(true)} />}
    </div>
  );
}

type Press =
  | { kind: "move"; id: number; x: number; y: number; from: Rect; moved: boolean }
  | { kind: "resize"; id: number; x: number; y: number; from: Rect; corner: Corner; moved: boolean }
  | { kind: "turn"; id: number; x: number; y: number; from: Rect; middle: { x: number; y: number }; moved: boolean };

/** Under this many px on a side, the corner handles sit further out, so the middle can still be taken hold of. */
const SMALL_ON_SCREEN = 96;
function PictureHandles({ image, pageKey, pageWidth, pageHeight, scale, onScreen, selected, controller, onSplit, onEdge }: {
  image: PageImage; pageKey: string; pageWidth: number; pageHeight: number; scale: number; onScreen: Rect | null; selected: boolean; controller: PageImagesController;
  onSplit?: (pageKey: string, id: string) => void;
  onEdge?: (pageKey: string, id: string, on: boolean) => void;
}) {
  const t = useT();
  const press = useRef<Press | null>(null);
  const rect: Rect = { x: image.x, y: image.y, w: image.w, h: image.h };

  // Where the buttons were, from the picture's middle: they follow it from there, not to and fro.
  const held = useRef<{ x: number; y: number } | undefined>(undefined);
  const start = (e: ReactPointerEvent, next: Press) => {
    if (!isPrimaryPress(e)) return;
    e.stopPropagation(); // the page under it neither draws nor scrolls with this press
    e.preventDefault();
    press.current = next;
    capturePointer(e.currentTarget, e.pointerId);
  };
  const onBoxDown = (e: ReactPointerEvent) => start(e, { kind: "move", id: e.pointerId, x: e.clientX, y: e.clientY, from: rect, moved: false });
  const onCornerDown = (corner: Corner) => (e: ReactPointerEvent) =>
    start(e, { kind: "resize", id: e.pointerId, x: e.clientX, y: e.clientY, from: rect, corner, moved: false });
  const onTurnDown = (e: ReactPointerEvent) => {
    const box = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect(); // around the turned box: its middle is the picture's
    start(e, { kind: "turn", id: e.pointerId, x: e.clientX, y: e.clientY, from: rect, middle: { x: box.left + box.width / 2, y: box.top + box.height / 2 }, moved: false });
  };
  const onMove = (e: ReactPointerEvent) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (!p.moved && Math.hypot(dx, dy) < DRAG_SLOP_PX) return;
    p.moved = true;
    controller.preview(pageKey, image.id, p.kind === "move"
      ? moved({ ...p.from, rot: image.rot }, dx / scale, dy / scale, pageWidth, pageHeight)
      : p.kind === "turn" ? { rot: turnToward(e.clientX - p.middle.x, e.clientY - p.middle.y) }
        : resizedTurned(p.from, image.rot, p.corner, dx / scale, dy / scale, pageWidth, pageHeight));
  };
  const onUp = (e: ReactPointerEvent) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    if (p.moved) {
      const now = controller.image(pageKey, image.id);
      if (now) controller.setRect(pageKey, image.id, { x: now.x, y: now.y, w: now.w, h: now.h, rot: now.rot });
    }
    controller.select(pageKey, image.id);
  };
  const onCancel = () => { if (press.current?.moved) controller.cancelPreview(); press.current = null; };

  const onKey = (e: KeyboardEvent) => {
    if (isImeComposing(e)) return;
    const step = (e.shiftKey ? 5 : 1) * NUDGE;
    const nudge = e.key === "ArrowLeft" ? [-step, 0] : e.key === "ArrowRight" ? [step, 0] : e.key === "ArrowUp" ? [0, -step] : e.key === "ArrowDown" ? [0, step] : null;
    if (nudge) {
      e.preventDefault();
      controller.select(pageKey, image.id);
      const next = moved({ ...rect, rot: image.rot }, nudge[0]!, nudge[1]!, pageWidth, pageHeight);
      controller.setRect(pageKey, image.id, next);
    } else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); controller.removeImage(pageKey, image.id); }
    else if (isEscapeKey(e)) { e.preventDefault(); controller.clearSelection(); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); controller.select(pageKey, image.id); }
  };

  const sticker = isPageSticker(image);
  const label = image.alt || (sticker ? t("Sticker") : t("Picture"));
  const art = selected && sticker ? readStickerArt(image.art) : null;
  const split = onSplit && art && canSplitSticker(art) ? () => onSplit(pageKey, image.id) : undefined;
  const edged = stickerHasEdge(image);
  const edge = onEdge && art ? () => onEdge(pageKey, image.id, !edged) : undefined;
  const small = Math.min(image.w, image.h) * scale < SMALL_ON_SCREEN;
  const laid = { x: image.x * scale, y: image.y * scale, w: image.w * scale, h: image.h * scale, rot: image.rot };
  const sheet = { width: pageWidth * scale, height: pageHeight * scale };
  const actions = selected ? actionsPlace(laid, small, sheet, onScreen, split || edge ? 2 : 1, held.current) : null;
  held.current = actions ? { x: actions.x - laid.x - laid.w / 2, y: actions.y - laid.y - laid.h / 2 } : undefined;
  const shifts = handleShifts(laid, small, sheet);
  return (
    <>
      <div
        className={classNames("page-image-box", selected && "page-image-box--selected", small && "page-image-box--small")}
        style={{ "--pi-left": px(image.x * scale), "--pi-top": px(image.y * scale), "--pi-width": px(image.w * scale), "--pi-height": px(image.h * scale), "--pi-rot": `${image.rot ?? 0}deg` } as CSSProperties}
        data-page-image-box={image.id}
        role="group"
        tabIndex={0}
        aria-label={label}
        onPointerDown={onBoxDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onCancel}
        onKeyDown={onKey}
        onFocus={() => controller.select(pageKey, image.id)}
      >
        {selected && CORNERS.map((corner) => (
          <span
            key={corner}
            className={`page-image-handle page-image-handle--${corner}`}
            data-page-image-handle={corner}
            style={{ "--pi-handle-x": px(shifts[corner]?.x ?? 0), "--pi-handle-y": px(shifts[corner]?.y ?? 0) } as CSSProperties}
            role="separator"
            aria-label={t("Resize picture")}
            onPointerDown={onCornerDown(corner)}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onCancel}
          />
        ))}
        {selected && (
          <span
            className="page-image-turn"
            data-page-image-turn
            style={{ "--pi-handle-x": px(shifts.turn?.x ?? 0), "--pi-handle-y": px(shifts.turn?.y ?? 0) } as CSSProperties}
            role="separator"
            aria-label={t("Turn picture")}
            onPointerDown={onTurnDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onCancel}
          ><RotateCw size={16} aria-hidden="true" /></span>
        )}
      </div>
      {actions && (
        // Beside the box, not in it: the buttons stay upright and the press never starts a move.
        <div className="page-image-actions" style={{ "--pi-actions-x": px(actions.x), "--pi-actions-y": px(actions.y) } as CSSProperties} onPointerDown={(e) => e.stopPropagation()}>
          {(split || edge) && <StickerMenu edged={edged} onEdge={edge} onSplit={split} />}
          <Pressable
            type="button"
            className="page-image-action page-image-delete"
            aria-label={sticker ? t("Delete sticker") : t("Delete picture")}
            title={sticker ? t("Delete sticker") : t("Delete picture")}
            onClick={() => controller.removeImage(pageKey, image.id)}
          ><Trash2 size={16} /></Pressable>
        </div>
      )}
    </>
  );
}

/** A placed sticker's small menu. */
function StickerMenu({ edged, onEdge, onSplit }: { edged: boolean; onEdge?: () => void; onSplit?: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const pop = usePopover<HTMLButtonElement>({ open, onClose: () => setOpen(false) });
  return (
    <>
      <Pressable ref={pop.anchor} type="button" className="page-image-action" aria-label={t("More")} title={t("More")} aria-haspopup="menu" aria-expanded={open} data-page-sticker-more onClick={() => setOpen((on) => !on)}>
        <Ellipsis size={16} />
      </Pressable>
      {open && (
        <Menu popover={pop as PopoverState<HTMLElement>} label={t("Sticker")} sheet={false}>
          {onEdge && <MenuItem checked={edged} data-page-sticker-edge onSelect={() => { setOpen(false); onEdge(); }}>{t("White edge")}</MenuItem>}
          {onSplit && <MenuItem onSelect={() => { setOpen(false); onSplit(); }}>{t("Turn into strokes")}</MenuItem>}
        </Menu>
      )}
    </>
  );
}
