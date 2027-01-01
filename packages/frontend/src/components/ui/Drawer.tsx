import type { ReactNode } from "react";
import { useDismiss } from "../../hooks/useEscapeKey";
import { useSwipe } from "../../hooks/useSwipe";
import { Modal } from "./Modal";
import { SheetHeader } from "./SheetHeader";

/** A column from the right edge, over the page (on ui/Modal): a phone's way to what a wide screen has in its right
 *  column. The page shows beside it and keeps its place; a tap there, a swipe to the right, ×, Esc and Back close it. */
export function Drawer({ label, title, actions, onClose, children }: {
  /** Accessible name. */
  label: string;
  title: string;
  /** Drawn in the header before ×. */
  actions?: ReactNode;
  onClose: () => void;
  /** Fills the column under the header and scrolls by itself. */
  children: ReactNode;
}) {
  const swipe = useSwipe((direction) => { if (direction === -1) onClose(); });
  // Where the browser does not send Back to a dialog, it comes through the history entry this leaves.
  useDismiss(onClose, true);
  return (
    <Modal label={label} className="ui-drawer-layer" onClose={onClose} initialFocus="dialog">
      <div className="ui-drawer" {...swipe}>
        <SheetHeader title={title} onClose={onClose} actions={actions} />
        {children}
      </div>
    </Modal>
  );
}
