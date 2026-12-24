import { ClipboardPaste } from "lucide-react";
import { useT } from "../../lib/i18n";
import { formatChord } from "../../lib/shortcuts";
import { Pressable } from "../ui";

/** 「貼上」 of the Select tool, in the page toolbar (beside undo) so touch has it without a keyboard. What acts on a
 *  selection (copy, delete…) is under its frame (SelectionActions), so nothing is offered twice. */
export default function PageClipboardButtons({ onPaste }: { onPaste: () => void }) {
  const t = useT();
  const paste = t("Paste ({keys})", { keys: formatChord("$mod+v") });
  return <Pressable type="button" className="ink-tool-btn" data-page-paste aria-label={paste} title={paste} onClick={onPaste}><ClipboardPaste size={16} /></Pressable>;
}
