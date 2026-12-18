import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { COLLAPSE_DRAG_OVERSHOOT, usePaneWidthState } from "../../lib/paneWidths";
import { capturePointer, DRAG_SLOP_PX } from "../../lib/pointerDrag";
import { currentSelection } from "../../lib/documentAccess";
import { pressedOnScreen } from "../../lib/touchHold";
import { observeSize } from "../../lib/observeSize";
import { layerClass } from "./layer";

const KEY_STEP = 16;
const DRAGGING_CLASS = "onden-pane-dragging";

type Props = {
  /** The handle's own class beside `.pane-resizer`: where it sits is CSS. */
  className: string;
  label: string;
  /** The width the person chose; null = the stylesheet's, read off the pane. */
  width: number | null;
  min: number;
  max: number;
  /** Used until the pane has been measured. */
  fallback: number;
  /** 1: a pane on the left, dragging right widens it. -1: a pane on the right. */
  grows: 1 | -1;
  /** Room to leave for the column beside the pane, inside the pane's parent. */
  keepBeside?: number;
  onResize: (px: number) => void;
  /** Double-click: back to the default. */
  onReset: () => void;
  onDragStart?: () => void;
  /** A drag that ends COLLAPSE_DRAG_OVERSHOOT px below the minimum calls this; without it a drag stops at the minimum. */
  onFold?: () => void;
};

/**
 * The drag handle on a pane's inner edge, a direct child of the pane. Drag,
 * double-click and the arrow/Home/End keys all end in `onResize` or `onReset`.
 * Arrow keys move the handle's edge: → widens a pane on the left, ← one on the
 * right. Past the fold point the handle shows that letting go folds the pane.
 * The hosts are PaneResizer (the shell's side panes) and ColumnResizer (a
 * column inside a page).
 */
export default function PaneHandle({ className, label, width, min, max, fallback, grows, keepBeside, onResize, onReset, onDragStart, onFold }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; startX: number; startWidth: number; collapse: boolean; preview: boolean; pending?: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [collapsing, setCollapsing] = useState(false);
  const [measured, setMeasured] = useState<number | null>(null);
  const [outer, setOuter] = useState(0);
  const { viewport } = usePaneWidthState();

  // With no chosen width the pane has its stylesheet width; read it off the pane.
  useLayoutEffect(() => {
    const pane = ref.current?.parentElement;
    const w = Math.round(pane?.getBoundingClientRect().width ?? 0);
    setMeasured(w > 0 ? w : null);
    setOuter(pane?.parentElement?.clientWidth ?? 0);
  }, [width, viewport]);
  useLayoutEffect(() => () => document.body.classList.remove(DRAGGING_CLASS), []);
  useLayoutEffect(() => {
    const handle = ref.current;
    const pane = handle?.parentElement;
    if (!handle || !pane || !onFold || grows !== -1) return;
    const measure = () => handle.style.setProperty("--pane-height", `${pane.clientHeight}px`);
    measure();
    return observeSize(pane, measure);
  }, [grows, onFold]);

  const now = width ?? measured ?? fallback;
  const widest = keepBeside !== undefined && outer > 0 ? Math.max(min, Math.min(max, outer - keepBeside)) : max;
  const commit = (px: number) => onResize(Math.max(min, Math.min(px, widest)));

  const selectingInPane = () => {
    const selection = currentSelection();
    const pane = ref.current?.parentElement;
    return selection && !selection.isCollapsed && pane &&
      (pane.contains(selection.anchorNode) || pane.contains(selection.focusNode));
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current) return;
    e.preventDefault();
    if (selectingInPane()) return;
    capturePointer(e.currentTarget, e.pointerId);
    drag.current = { id: e.pointerId, startX: e.clientX, startWidth: now, collapse: false,
      preview: !!onFold && pressedOnScreen(e) };
    onDragStart?.();
    document.body.classList.add(DRAGGING_CLASS);
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.id !== e.pointerId) return;
    const wanted = current.startWidth + (e.clientX - current.startX) * grows;
    current.collapse = !!onFold && wanted < min - COLLAPSE_DRAG_OVERSHOOT;
    setCollapsing(current.collapse);
    if (!current.preview) return commit(wanted);
    // Move just the divider until release. A live fit would relayout every PDF sheet per move.
    current.pending = Math.abs(e.clientX - current.startX) < DRAG_SLOP_PX ? undefined : Math.max(min, Math.min(widest, wanted));
    const line = current.startX + ((current.pending ?? current.startWidth) - current.startWidth) * grows;
    e.currentTarget.style.setProperty("--pane-preview-x", `${line}px`);
    e.currentTarget.toggleAttribute("data-preview", current.pending !== undefined);
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.id !== e.pointerId) return;
    e.currentTarget.removeAttribute("data-preview");
    e.currentTarget.style.removeProperty("--pane-preview-x");
    drag.current = null;
    setCollapsing(false);
    if (e.type === "pointerup") {
      if (current.collapse) onFold?.();
      else if (current.pending !== undefined) commit(current.pending);
    }
    document.body.classList.remove(DRAGGING_CLASS);
    setDragging(false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const toward = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (toward) commit(now + toward * grows * KEY_STEP);
    else if (e.key === "Home") commit(min);
    else if (e.key === "End") commit(widest);
    else return;
    e.preventDefault();
  };

  return (
    <div
      ref={ref}
      className={`pane-resizer ${className}`}
      role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label={label}
      aria-valuenow={now} aria-valuemin={min} aria-valuemax={widest}
      data-dragging={dragging || undefined} data-collapsing={collapsing || undefined} data-customized={width !== null || undefined}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove}
      onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}
      onDoubleClick={() => { if (!selectingInPane()) onReset(); }}
      onKeyDown={onKeyDown}
    >{dragging && <span aria-hidden="true" className={`${layerClass.fixed} pane-resizer-preview`} />}</div>
  );
}
