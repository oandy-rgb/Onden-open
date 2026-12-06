import { ClipboardPaste, Copy } from "lucide-react";
import { useT } from "../../lib/i18n";
import { formatChord } from "../../lib/shortcuts";
import { Pressable } from "../ui";

/** 「複製」「貼上」 of the Select tool, in the page toolbar (beside undo) so touch has them without a keyboard. */
export default function PageClipboardButtons({ canCopy, canPaste, onCopy, onPaste }: { canCopy: boolean; canPaste: boolean; onCopy: () => void; onPaste: () => void }) {
  const t = useT();
  const copy = t("Copy ({keys})", { keys: formatChord("$mod+c") });
  const paste = t("Paste ({keys})", { keys: formatChord("$mod+v") });
  return (
    <>
      <Pressable type="button" className="ink-tool-btn" data-page-copy disabled={!canCopy} aria-label={copy} title={copy} onClick={onCopy}><Copy size={16} /></Pressable>
      <Pressable type="button" className="ink-tool-btn" data-page-paste disabled={!canPaste} aria-label={paste} title={paste} onClick={onPaste}><ClipboardPaste size={16} /></Pressable>
    </>
  );
}
