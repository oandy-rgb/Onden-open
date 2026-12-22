import { useEffect } from "react";
import { useT } from "../../lib/i18n";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { followDragPointer, splitDrag, useSplitDrag } from "../../lib/splitViewStore";

/** The translucent 「放在右邊」 landing shown while a view tab, a sidebar note, a
 *  top-bar function or the right pane's header is dragged. It only paints:
 *  the pointer is followed by followDragPointer (HTML5 drags) or by the
 *  source's own pointer drag (the sidebar), both ending in splitDrag. */
export default function SplitDropHint() {
  const t = useT();
  const drag = useSplitDrag();
  const live = drag !== null;
  useEffect(() => (live ? followDragPointer() : undefined), [live]);
  // Esc gives the drag up: nothing opens.
  useEscapeKey(() => { splitDrag.cancel(); }, live);
  if (!drag) return null;
  return (
    <div ref={splitDrag.landing} className={drag.destination === "left" ? "split-drop split-drop--left" : "split-drop split-drop--right"}
      data-active={drag.side !== null || undefined} aria-hidden="true">
      <span>{drag.destination === "left" ? t("Drop to read on the left") : t("Drop to open on the right")}</span>
    </div>
  );
}
