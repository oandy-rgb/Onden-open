import { INK_SIZES } from "../lib/inkSizes";
import { Bookmark, ClipboardPaste, Eraser, Hand, Highlighter, Pen, Pipette, Redo2, Ellipsis, Undo2 } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { DEFAULT_QUICK_COLORS, type InkActiveTool, type InkPaletteState, type InkPreset, type InkShapeFill, type InkShapeKind } from "../lib/ink";
import { useInkPalette } from "../hooks/useInkPalette";
import { useEyedropper } from "../hooks/useEyedropper";
import { useT } from "../lib/i18n";
import { formatChord } from "../lib/shortcuts";
import InkColorPanel, { ColorSwatch } from "./InkColorPanel";
import InkInsertButton from "./InkInsertButton";
import InkPresetButton from "./InkPresetButton";
import InkShapeButton from "./InkShapePicker";
import { PageClipboardButtons } from "./page";
import { ToolbarMoreContext, type ToolbarMoreItem } from "./toolbarMore";
import { Popover, Pressable, layerClass, surfaceHost, usePopover } from "./ui";
import "./InkToolbar.css";
import { observeSize } from "../lib/observeSize";
import { useStickyFootClearance } from "../hooks/useStickyFootClearance";
import { classNames } from "../lib/utils";
import { BREAKPOINT_PX, isCoarsePointer } from "../lib/mediaQuery";

// Shared ink toolbar: tool / color / size / history. Extracted from
// InkNodeView so the knowledge-canvas pen mode (CanvasInkLayer) reuses the
// exact same chrome instead of growing a sibling dialect.

// Ink colours are stored as canonical (light-theme) hex values; lib/ink inverts
// lightness at render time in dark mode. The toolbar shows five quick colours
// (the person's own, lib/ink/palette) and a 「更多」 button for the full palette.
// The colours the toolbar started with, before they could be changed:
export const INK_COLORS: Array<{ id: string; value: string }> = [
  { id: "ink", value: DEFAULT_QUICK_COLORS[0]! },
  { id: "oxblood", value: DEFAULT_QUICK_COLORS[1]! },
  { id: "blue", value: DEFAULT_QUICK_COLORS[2]! },
  { id: "amber", value: DEFAULT_QUICK_COLORS[3]! },
  { id: "red", value: DEFAULT_QUICK_COLORS[4]! },
];

/** One of four: three draw, Hand pans (one finger; two fingers always pan
 *  and zoom). */
const TOOLS: Array<InkToolEntry<InkActiveTool>> = [
  { id: "pen", label: "Pen", icon: <Pen size={16} /> },
  { id: "highlighter", label: "Highlighter", icon: <Highlighter size={16} /> },
  { id: "eraser", label: "Eraser", icon: <Eraser size={16} /> },
  { id: "hand", label: "Hand", icon: <Hand size={16} /> },
];

/** On a phone the bar is two rows: these drawing tools, then colour, insert, undo, redo, stickers, more and enlarge. Every
 *  other tool a host adds, the pen presets and 「貼上」 are in 「⋯」 there instead. This is the one place that says so. */
const TOOLS_ON_THE_PHONE_BAR: ReadonlySet<string> = new Set(["pen", "highlighter", "eraser", "shape", "hand", "text", "select"]);

/** A tool the host adds to the shared group (the PDF's Select and shapes).
 *  `label` and `hint` are English source strings, translated here. */
export type InkToolEntry<Id extends string> = {
  id: Id;
  label: string;
  icon: ReactNode;
  /** Longer tooltip after the label, for a tool that needs a sentence. */
  hint?: string;
  /** The attribute that carries `id` for styles and tests (default `data-ink-tool`). */
  dataAttr?: string;
};

type Props<Extra extends string> = {
  tool: InkActiveTool | Extra;
  onToolChange: (tool: InkActiveTool | Extra) => void;
  /** Host tools in the same group, before Pen / after Hand. Notes and the
   *  canvas pass none, so their toolbar is unchanged. */
  leadingTools?: Array<InkToolEntry<Extra>>;
  trailingTools?: Array<InkToolEntry<Extra>>;
  /** Pinned at the far right, after undo / redo (the PDF's "⋯" menu). */
  trailing?: ReactNode;
  /** Look only: just Hand among the built-in tools, no colour, size, stylus
   *  switch or history. The host's own tools and `trailing` stay. */
  readOnly?: boolean;
  /** The pen colour, as the hex value stored on strokes. */
  color: string;
  onColorChange: (color: string) => void;
  sizeId: string;
  onSizeChange: (size: { id: string; value: number }) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** The shape tool: one button that shows the last shape used and opens the
   *  list. Hosts whose engine draws shapes pass it; without it there is none. */
  shape?: { kind: InkShapeKind; onKindChange: (kind: InkShapeKind) => void; fill: InkShapeFill; onFillChange: (fill: InkShapeFill) => void };
  /** 「插入」: a picture from the photo library / files or the camera. The host
   *  uploads and places what is chosen; hosts without a place for pictures (the
   *  PDF) pass none and the toolbar has no such button. */
  insert?: { onFiles: (files: File[]) => void; busy?: boolean };
  className?: string;
  /** 「貼上」 of a page that takes a paste: beside undo while the Select tool is in hand, and always in 「⋯」 on a phone. */
  paste?: { selecting: boolean; onPaste: () => void };
  /** Docked under a page (a handwriting note, a PDF). On a touch screen where one row would cut a button off,
   *  the buttons then wrap into rows, all of them in view; otherwise, and on the board's floating bar, they are
   *  one row whose tools scroll. */
  docked?: boolean;
};

/** How much short of one more button the row is, 0 where it has the room or already holds 「貼上」. */
function pasteShortfall(root: HTMLElement, scroll: HTMLElement): number {
  const last = scroll.lastElementChild, button = scroll.querySelector<HTMLElement>(".ink-tool-btn");
  if (!last || !button || root.querySelector("[data-page-paste]")) return 0;
  return Math.max(0, button.offsetWidth - (scroll.getBoundingClientRect().right - last.getBoundingClientRect().right));
}

export default function InkToolbar<Extra extends string = never>({
  tool, onToolChange, leadingTools = [], trailingTools = [], trailing, readOnly = false,
  color, onColorChange, sizeId, onSizeChange,
  canUndo, canRedo, onUndo, onRedo, shape, insert, className, docked = false, paste,
}: Props<Extra>) {
  const t = useT();
  const colors = useInkPalette();
  const hasShape = shape !== undefined && !readOnly;
  const hasInsert = insert !== undefined;
  // A colour from the full palette: use it and remember it among the recent ones.
  const pickFromPalette = (value: string) => { onColorChange(value); colors.noteUsed(value); };
  const pickCustom = (value: string) => { onColorChange(value); colors.addCustom(value); };
  // The eyedropper: the next press on the page takes the colour stored there.
  const [picking, setPicking] = useState(false);
  const { missed } = useEyedropper(picking && !readOnly, pickFromPalette, () => setPicking(false));
  useEffect(() => { setPicking(false); }, [tool]); // another tool is another job
  // A preset brings back its tool, colour and thickness together.
  const applyPreset = (preset: InkPreset) => {
    onToolChange(preset.tool);
    onColorChange(preset.color);
    const size = INK_SIZES.find((s) => s.id === preset.sizeId);
    if (size) onSizeChange(size);
  };
  const rootRef = useRef<HTMLDivElement>(null);
  useStickyFootClearance(rootRef);
  const [overflows, setOverflows] = useState(false);
  // The bar's width while its buttons are in rows, null while they are one row.
  const [wrappedWidth, setWrappedWidth] = useState<number | null>(null);
  const wraps = wrappedWidth !== null;
  // A phone's width: the rows are then fixed groups, so switching tools moves nothing.
  const narrow = wraps && wrappedWidth <= BREAKPOINT_PX.phone;
  const [presetsFromMore, setPresetsFromMore] = useState(false);
  // Wrapped rows keep colour and size as one button.
  const compact = wraps || overflows;
  const [panelOpen, setPanelOpen] = useState(false);
  const pop = usePopover<HTMLElement>({ open: compact && panelOpen, onClose: () => setPanelOpen(false) });
  // Width the scrolling part needs with colour and size inline. Only the
  // expanded layout can measure it, so it is kept for deciding when to expand.
  const fullWidth = useRef<number | null>(null);
  // Likewise the width one row with everything needs, for deciding when wrapped rows can become one again.
  const rowWidth = useRef(0);
  const builtIn: Array<InkToolEntry<InkActiveTool>> = readOnly ? TOOLS.filter((entry) => entry.id === "hand") : TOOLS;
  const entries: Array<InkToolEntry<InkActiveTool | Extra>> = [...leadingTools, ...builtIn, ...trailingTools];

  // Only where there is a 「⋯」 to hold them (`trailing`): nothing leaves the bar without a way to it.
  const tucks = narrow && !!trailing;
  const inMore = (id: string) => tucks && !TOOLS_ON_THE_PHONE_BAR.has(id);
  const moreItems: ToolbarMoreItem[] = !tucks ? [] : [
    ...(readOnly ? [] : [{ id: "preset", label: t("Pen presets…"), icon: <Bookmark size={16} aria-hidden="true" />, onSelect: () => setPresetsFromMore(true) }]),
    ...(paste ? [{ id: "paste", label: t("Paste"), icon: <ClipboardPaste size={16} aria-hidden="true" />, onSelect: paste.onPaste }] : []),
    ...entries.filter((entry) => inMore(entry.id)).map((entry) => ({ id: entry.id, label: t(entry.label), icon: entry.icon, checked: tool === entry.id, dataAttr: entry.dataAttr ?? "data-ink-tool", onSelect: () => onToolChange(entry.id) })),
  ];

  // Collapse colour and size into one button when the tools row would
  // overflow; measured from the real width, not guessed from the device.
  useLayoutEffect(() => { fullWidth.current = null; setOverflows(false); setWrappedWidth(null); }, [entries.length, readOnly, hasShape, hasInsert]);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const scroll = root?.querySelector<HTMLElement>(".ink-toolbar-scroll");
    if (!root || !scroll) return;
    if (wraps) {
      // The scrolling part has no box of its own here: the bar's width is what changes.
      const resize = () => {
        // A panel opened from 「⋯」 does not outlast the phone's width (a turn of the phone).
        if (root.clientWidth > BREAKPOINT_PX.phone) setPresetsFromMore(false);
        if (root.clientWidth < rowWidth.current) return setWrappedWidth(root.clientWidth);
        setWrappedWidth(null);
        setOverflows(false);
      };
      // Applied before this frame is painted (a plain update from an observer is a later task: the old arrangement at the
      // new width was drawn once, e.g. the toolbar jumping 88px on a turned phone).
      return observeSize(root, () => flushSync(resize));
    }
    const measure = () => {
      let over = scroll.scrollWidth - scroll.clientWidth;
      // On a docked touch bar the room for 「貼上」, which comes with the Select tool, is counted before it is there:
      // choosing that tool then does not change the bar's shape.
      if (over <= 0 && docked && !readOnly && isCoarsePointer()) over = pasteShortfall(root, scroll);
      if (!overflows && !readOnly) {
        fullWidth.current = over > 0 ? scroll.clientWidth + over : scroll.scrollWidth;
        if (over > 0) setOverflows(true);
      } else if (over > 0 && docked && isCoarsePointer()) {
        rowWidth.current = root.clientWidth + over;
        setWrappedWidth(root.clientWidth);
      } else if (fullWidth.current !== null && scroll.clientWidth >= fullWidth.current) {
        setOverflows(false);
      }
    };
    measure();
    return observeSize(scroll, () => flushSync(measure));
  }, [docked, wraps, overflows, readOnly, entries.length, hasShape, hasInsert]);

  return (
    <div ref={rootRef} className={classNames("ink-note-toolbar", wraps && "ink-note-toolbar--wrap", narrow && "ink-note-toolbar--narrow", className)}>
      <div className="ink-toolbar-scroll">
      <div className="ink-toolbar-group" role="group" aria-label={t("Tool")}>
        {entries.filter((entry) => !inMore(entry.id)).map((entry) => {
          const name = entry.hint ? `${t(entry.label)} — ${t(entry.hint)}` : t(entry.label);
          const shapeButton = hasShape && entry.id === "hand" ? (
            <InkShapeButton
              key="shape"
              kind={shape.kind}
              fill={shape.fill}
              active={tool === "shape"}
              onKindChange={shape.onKindChange}
              onFillChange={shape.onFillChange}
              onActivate={() => onToolChange("shape")}
            />
          ) : null;
          return (
            <Fragment key={entry.id}>
              {shapeButton}
            <Pressable
              key={entry.id}
              type="button"
              className={tool === entry.id ? "ink-tool-btn active" : "ink-tool-btn"}
              onClick={() => onToolChange(entry.id)}
              aria-pressed={tool === entry.id}
              aria-label={name}
              title={name}
              {...{ [entry.dataAttr ?? "data-ink-tool"]: entry.id }}
            >{entry.icon}</Pressable>
            </Fragment>
          );
        })}
      </div>
      {!readOnly && <>
      {insert && (
        <div className="ink-toolbar-group" role="group" aria-label={t("Insert")}>
          <InkInsertButton onFiles={insert.onFiles} busy={insert.busy} />
        </div>
      )}
      {compact ? (
        <div className="ink-toolbar-group">
          <Pressable
            ref={pop.anchor as React.RefObject<HTMLButtonElement>}
            type="button"
            className={panelOpen ? "ink-tool-btn active" : "ink-tool-btn"}
            onClick={() => setPanelOpen((open) => !open)}
            aria-haspopup="dialog"
            aria-expanded={panelOpen}
            aria-label={t("Color and size")}
            title={t("Color and size")}
            data-ink-compact-trigger=""
          >
            <span
              className={`ink-compact-dot ink-compact-dot--${sizeId}`}
              style={{ "--ink-swatch-color": color } as CSSProperties}
            />
          </Pressable>
        </div>
      ) : <>
        <InkColorGroup color={color} palette={colors.palette} onQuick={onColorChange} onPalette={pickFromPalette} onLive={onColorChange} onCustom={pickCustom} onQuickSlot={(slot) => colors.setQuickSlot(slot, color)} onEyedropper={() => setPicking(true)} />
        <InkSizeGroup sizeId={sizeId} onPick={onSizeChange} />
      </>}
      {!tucks && (
        <div className="ink-toolbar-group">
          <InkPresetButton pen={{ tool, color, sizeId }} onApply={applyPreset} />
        </div>
      )}
      </>}
      </div>
      {compact && panelOpen && (
        <Popover popover={pop} label={t("Color and size")} className="ink-compact-panel">
          <InkColorGroup inline color={color} palette={colors.palette} onQuick={(c) => { onColorChange(c); setPanelOpen(false); }} onPalette={pickFromPalette} onLive={onColorChange} onCustom={pickCustom} onQuickSlot={(slot) => colors.setQuickSlot(slot, color)} onEyedropper={() => { setPanelOpen(false); setPicking(true); }} />
          <InkSizeGroup sizeId={sizeId} onPick={(z) => { onSizeChange(z); setPanelOpen(false); }} />
        </Popover>
      )}
      {!readOnly && (
      <div className="ink-toolbar-group ink-toolbar-group--history" role="group" aria-label={t("History")}>
        <Pressable
          className="ink-tool-btn"
          onClick={onUndo}
          disabled={!canUndo}
          aria-label={t("Undo ({keys})", { keys: formatChord("$mod+z") })} title={t("Undo ({keys})", { keys: formatChord("$mod+z") })}
        ><Undo2 size={16} /></Pressable>
        <Pressable
          className="ink-tool-btn"
          onClick={onRedo}
          disabled={!canRedo}
          aria-label={t("Redo ({keys})", { keys: formatChord("$mod+shift+z") })} title={t("Redo ({keys})", { keys: formatChord("$mod+shift+z") })}
        ><Redo2 size={16} /></Pressable>
      </div>
      )}
      {trailing && (
        <ToolbarMoreContext.Provider value={{ items: moreItems, active: moreItems.some((item) => item.checked), onOpen: () => setPresetsFromMore(false) }}>
          <div className="ink-toolbar-group ink-toolbar-group--trailing">
            {paste?.selecting && !tucks && <PageClipboardButtons onPaste={paste.onPaste} />}
            {trailing}
          </div>
        </ToolbarMoreContext.Provider>
      )}
      {tucks && !readOnly && (
        <InkPresetButton pen={{ tool, color, sizeId }} onApply={applyPreset}
          from={{ open: presetsFromMore, onClose: () => setPresetsFromMore(false), anchor: () => rootRef.current?.querySelector<HTMLElement>("[data-pdf-more]") ?? null }} />
      )}
      {picking && !readOnly && createPortal(
        <div className={`${layerClass.fixed} ink-eyedropper-hint ui-surface--float`} role="status" data-ink-eyedropper-ui="" data-ink-eyedropper-missed={missed ? "" : undefined}>
          <Pressable
            type="button"
            className="ink-tool-btn active"
            onClick={() => setPicking(false)}
            aria-pressed="true"
            aria-label={t("Pick a color from the page")}
            title={t("Pick a color from the page")}
            data-ink-eyedropper-stop=""
          ><Pipette size={16} /></Pressable>
          <span>{missed ? t("Nothing there. Tap a stroke, shape or text.") : t("Tap a stroke, shape or text to take its color")}</span>
          <Pressable type="button" className="ink-eyedropper-cancel" onClick={() => setPicking(false)}>{t("Cancel")}</Pressable>
        </div>,
        surfaceHost(),
      )}
    </div>
  );
}

/** The five quick colours and 「更多」. In the toolbar 「更多」 opens its own panel; in
 *  the collapsed colour-and-size panel (`inline`) it unfolds the full panel in place. */
function InkColorGroup({
  color, palette, inline = false, onQuick, onPalette, onLive, onCustom, onQuickSlot, onEyedropper,
}: {
  color: string;
  palette: InkPaletteState;
  inline?: boolean;
  onQuick: (color: string) => void;
  onPalette: (color: string) => void;
  onLive: (color: string) => void;
  onCustom: (color: string) => void;
  onQuickSlot: (slot: number) => void;
  onEyedropper: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const pop = usePopover<HTMLElement>({ open: open && !inline, onClose: () => setOpen(false) });
  // The current colour is not one of the five: the button shows it, as the active one.
  const offQuick = !palette.quick.some((c) => c.toLowerCase() === color.toLowerCase());
  // Picking from the page needs the page in view: the panel closes, the hint takes over.
  const panel = <InkColorPanel color={color} palette={palette} onPick={onPalette} onLive={onLive} onCustom={onCustom} onQuickSlot={onQuickSlot} onEyedropper={() => { setOpen(false); onEyedropper(); }} />;
  return (
    <div className="ink-toolbar-group" role="group" aria-label={t("Color")}>
      {palette.quick.map((c) => (
        <ColorSwatch key={c} color={c} active={color.toLowerCase() === c.toLowerCase()} onPick={onQuick} />
      ))}
      <Pressable
        ref={pop.anchor as React.RefObject<HTMLButtonElement>}
        type="button"
        className={offQuick || open ? "ink-tool-btn ink-color-more active" : "ink-tool-btn ink-color-more"}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("More colors")}
        title={t("More colors")}
        data-ink-more-colors=""
      >{offQuick ? <span className="ink-compact-dot ink-compact-dot--medium" style={{ "--ink-swatch-color": color } as CSSProperties} /> : <Ellipsis size={16} />}</Pressable>
      {open && !inline && <Popover popover={pop} label={t("More colors")} className="ink-color-popover">{panel}</Popover>}
      {open && inline && <div className="ink-color-inline">{panel}</div>}
    </div>
  );
}

function InkSizeGroup({ sizeId, onPick }: { sizeId: string; onPick: (size: { id: string; value: number }) => void }) {
  const t = useT();
  return (
    <div className="ink-toolbar-group" role="group" aria-label={t("Size")}>
      {INK_SIZES.map((s) => (
        <Pressable
          key={s.id}
          type="button"
          className={sizeId === s.id ? "ink-size-btn active" : "ink-size-btn"}
          onClick={() => onPick(s)}
          aria-pressed={sizeId === s.id}
          aria-label={t(s.label)}
          title={t(s.label)}
        >
          <span className={`ink-size-dot ink-size-dot--${s.id}`} />
        </Pressable>
      ))}
    </div>
  );
}
