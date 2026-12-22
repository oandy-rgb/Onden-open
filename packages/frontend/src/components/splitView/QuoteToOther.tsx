import { useState, type CSSProperties } from "react";
import { addToast, useNode } from "../../lib/appStore";
import { writeErrors } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { displayTitle } from "../../lib/noteLabel";
import type { PaneTarget } from "../../lib/splitView";
import { noteAddress } from "../../hooks/useUrlLocation";
import { isNote } from "@onden/markdown/contract";
import { useSplitSelection } from "../../hooks/useSplitSelection";
import { clearSelection } from "../../lib/documentAccess";
import { loadRssQuote } from "../../modules";
import { Button, keepFocus } from "../ui";

function useTextNote(target: PaneTarget | null) {
  const node = useNode(target?.kind === "note" && target.tab === "content" ? target.id : null);
  return isNote(node) ? node : undefined;
}

/** A selection belongs to a mounted pane, even after swapping. Never quote a note into itself. */
export default function QuoteToOther({ left, right }: { left: PaneTarget | null; right: PaneTarget }) {
  const t = useT();
  const selection = useSplitSelection(true);
  const [busy, setBusy] = useState(false);
  const source = useTextNote(selection?.from === "left" ? left : right);
  const other = useTextNote(selection?.from === "left" ? right : left);
  if (!selection || !other || source?.id === other.id) return null;
  async function put() {
    if (!selection || !other || busy) return;
    setBusy(true);
    try {
      await (await loadRssQuote()).appendQuote(other.id, {
        passage: { text: selection.text, prefix: "", suffix: "" },
        source: { title: source?.title ?? "", url: source ? noteAddress(source.id) : null, feed: "" },
      });
      clearSelection();
    } catch (error) { writeErrors.report(error, addToast); } finally { setBusy(false); }
  }
  return (
    <Button size="sm" className="split-quote" disabled={busy}
      style={{ "--split-quote-x": `${selection.x}px`, "--split-quote-y": `${selection.y}px` } as CSSProperties}
      onMouseDown={keepFocus} onClick={() => void put()}>
      {t("Add to the other side: {name}", { name: displayTitle(other.title) })}
    </Button>
  );
}
