// The one-line 「add a note」 of a tag's page: the QuickCapture pattern (type → Enter → mint a real node) inline,
// so a tag feels like a living list you can append to in place.
//
//   1. POST /api/nodes          → mint a real content node (title only)
//   2. PUT  /api/nodes/:id/tags/:tagId → apply the tag
//      (this is the SAME spine-gated endpoint as the agent applyTag tool;
//       it seeds field defaults + template expansion)
//   3. onCreated()              → the caller refreshes.
//
// Minimal on purpose: title-only. Per-field editing stays in the inspector
// — this is the capture on-ramp, not a spreadsheet cell editor.

import { randomUUID } from "../../lib/uuid";
import { useCallback, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { writersFor, writeErrors } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { isEnterKey } from "../../lib/keys";
import { FieldError, Pressable, TextField } from "../ui";
import { useHasKeyboard } from "../../hooks/useKbdHint";
import "./QuickAddRow.css";

type Props = {
  /** Its tag is applied to every note minted here. */
  source: { id: string; name: string };
  /** Refresh what shows the tag's notes. */
  onCreated: () => void | Promise<void>;
  /** Start as one button with these words (a phone tag page with no notes); it becomes the input when pressed. */
  openLabel?: string;
};

// The form shows its own failure line, so its writer does not toast as well.
const rowWriter = writersFor({ notify: () => {} }).note;

export default function QuickAddRow({ source, onCreated, openLabel }: Props) {
  const hasKeyboard = useHasKeyboard();
  const t = useT();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attemptRef = useRef<{ key: string; id: string } | null>(null);
  const slim = !!openLabel;
  const [open, setOpen] = useState(!slim);

  const submit = useCallback(async () => {
    const trimmed = title.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    // The row is created WITH the tag in one request (field
    // defaults and the template run as for any apply): it can never
    // exist untagged (GAP-125). The same title keeps the same id across a
    // retry, so a lost response cannot make a second row.
    const key = `${source.id}\u0000${trimmed}`;
    if (attemptRef.current?.key !== key) attemptRef.current = { key, id: randomUUID() };
    try {
      await rowWriter.create({ id: attemptRef.current.id, title: trimmed, markdown: "", tagIds: [source.id] });
      attemptRef.current = null;
      setTitle("");
      await onCreated();
    } catch (err) {
      setError(writeErrors.message(err));
    } finally {
      setBusy(false);
    }
  }, [title, busy, source.id, onCreated]);

  if (!open) {
    return (
      <div className="cv-quickadd cv-quickadd--slim">
        <Pressable type="button" className="cv-quickadd-open" onClick={() => setOpen(true)}>
          {openLabel}
        </Pressable>
      </div>
    );
  }
  return (
    <div className={slim ? "cv-quickadd cv-quickadd--slim" : "cv-quickadd"}>
      <div className="cv-quickadd-input-wrap">
        <Plus size={16} className="cv-quickadd-icon" aria-hidden />
        <TextField
          className="cv-quickadd-input"
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (isEnterKey(e)) { e.preventDefault(); void submit(); }
          }}
          placeholder={t("Add to #{name}…", { name: source.name })}
          aria-label={t("Add a new note to #{name}", { name: source.name })}
          // Not `disabled`: that takes the focus away, and the next title is typed straight after Enter.
          readOnly={busy}
          aria-busy={busy || undefined}
          autoFocus={slim}
          onBlur={() => { if (slim && !title.trim() && !busy && !error) setOpen(false); }}
        />
        {hasKeyboard && <span className="cv-quickadd-hint"><kbd>↵</kbd></span>}
      </div>
      {error && <FieldError className="cv-quickadd-error">{error}</FieldError>}
    </div>
  );
}
