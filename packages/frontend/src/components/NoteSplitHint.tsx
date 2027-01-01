import { useState } from "react";
import { NOTE_SPLIT_SUGGEST_CHARS, SPLIT_HINT_OFF_ATTR } from "@onden/markdown/note-split";
import type { ContentNode } from "../lib/api";
import { noteMarkActions } from "../lib/data";
import { getLocale, useT } from "../lib/i18n";
import { lazyWithReload } from "../lib/lazyWithReload";
import { Pressable } from "./ui";
import "./NoteSplitHint.css";

// 「這則筆記很大，要不要拆成幾則？」 (docs/architecture/proposals/split-large-note-2026-12-05.md): one quiet line
// at the top of a note over NOTE_SPLIT_SUGGEST_CHARS. Never a limit: writing goes on as before, the line only
// offers the split (its preview is NoteSplitDialog, loaded when opened) or to stop asking about this note.

const NoteSplitDialog = lazyWithReload(() => import("./NoteSplitDialog"), { floats: true });

/** About how many characters, written short in the reader's language (「59萬」, "590K"). */
function aboutSize(chars: number): string {
  return new Intl.NumberFormat(getLocale(), { notation: "compact", maximumFractionDigits: 0 }).format(chars);
}

/** Whether the hint is shown for `node` with a text of `size` characters. */
function showsSplitHint(node: Pick<ContentNode, "attrs">, size: number): boolean {
  return size >= NOTE_SPLIT_SUGGEST_CHARS && node.attrs?.[SPLIT_HINT_OFF_ATTR] !== "true";
}

export default function NoteSplitHint({ node, size }: { node: Pick<ContentNode, "id" | "title" | "attrs">; size: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!showsSplitHint(node, size) && !open) return null;
  return (
    <div className="note-split-hint" role="note">
      <span className="note-split-hint-text">
        {t("This note is large (about {size} characters), so typing may slow down. Split it into a few notes?", { size: aboutSize(size) })}
      </span>
      <span className="note-split-hint-actions">
        <Pressable className="note-split-hint-action tap-target" onClick={() => setOpen(true)}>{t("Split…")}</Pressable>
        <Pressable className="note-split-hint-action note-split-hint-quiet tap-target" onClick={() => noteMarkActions.hideSplitHint(node.id)}>
          {t("Don't remind me for this note")}
        </Pressable>
      </span>
      {open && <NoteSplitDialog node={node} onClose={() => setOpen(false)} />}
    </div>
  );
}
