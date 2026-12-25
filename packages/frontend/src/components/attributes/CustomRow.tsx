import { useFieldSave } from "./useFieldSave";
// Custom (free-form) attribute row — for attributes whose keys aren't
// in any of the node's class-tag schemas.
//
// Extracted from NodeAttributesPanel.tsx during Day 6 panel decomposition.
//
// The advanced toggle exposes is_inheritable ("Shares to children": the
// value also shows on notes nested under this one). Normal use just edits the
// value. The value's type is kept as it was (inferred when the property was
// added): a note fills values; types are a tag's structure, set on the tag
// page (user decision 2026-10-18).

import { useRef, useState } from "react";
import { useFieldDraft } from "../../hooks/useFieldDraft";
import { addToast } from "../../lib/appStore";
import { writeErrors } from "../../lib/data";
import type { NodeAttribute } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { isEnterKey, isEscapeKey } from "../../lib/keys";
import { Checkbox, Pressable, TextField } from "../ui";

export function CustomRow({
  attr,
  onSave,
  onDelete,
  readOnly = false,
}: {
  attr: NodeAttribute;
  onSave: (value: string, type: NodeAttribute["value_type"], is_inheritable: boolean) => Promise<void> | void;
  onDelete: () => void;
  /** Show the value only (a read-only note): no edit, no remove. */
  readOnly?: boolean;
}) {
  const t = useT();
  const { save, saving: saveSending } = useFieldSave();
  const [editing, setEditing] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  // Only what the person changed is held here; the rest follows the field, so a value from another device shows.
  const [shares, setShares] = useState<boolean | null>(null);
  const inh = shares ?? attr.is_inheritable;
  const sharesRef = useRef(inh);
  sharesRef.current = inh;
  // The same way out as every other field box: typed text is also sent when the row goes away (another device removed
  // the property) or the page is hidden. Escape and ✕ drop it.
  const draft = useFieldDraft<(value: string) => Promise<void> | void>({
    target: (value) => onSave(value, attr.value_type, sharesRef.current),
    targetKey: attr.key,
    committed: attr.value,
    commit: async (send, value) => {
      try { await send(value); } catch (error) { writeErrors.report(error, addToast); throw error; }
    },
  });
  const saving = saveSending || draft.status === "saving";

  const close = () => { draft.discard(); setEditing(false); setShares(null); };
  const commit = async () => {
    const typed = draft.status !== "idle" && draft.text !== attr.value;
    const sent = typed
      ? await (draft.status === "rejected" ? draft.retry() : draft.flush())
      // Nothing typed: the sharing switch, or the value as it is.
      : await save(() => onSave(attr.value, attr.value_type, inh));
    if (sent) close();
  };

  if (readOnly) {
    return (
      <>
        <span className="attr-key">📝 {attr.key}</span>
        <span className="attr-value attr-value--readonly">{attr.value || <em>{t("empty")}</em>}</span>
      </>
    );
  }

  if (!editing) {
    return (
      <>
        <span className="attr-key">📝 {attr.key}</span>
        <Pressable className="attr-value attr-value--clickable" onClick={() => setEditing(true)}>
          {attr.value || <em>{t("empty")}</em>}
        </Pressable>
        <Pressable className="attr-delete-btn" onClick={onDelete} title={t("Remove")}>✕</Pressable>
      </>
    );
  }

  return (
    <>
      <span className="attr-key">📝 {attr.key}</span>
      <TextField
        autoFocus
        className="attr-input attr-input--value"
        readOnly={saving}
        value={draft.text}
        onChange={(e) => draft.edit(e.target.value)}
        onKeyDown={(e) => {
          if (isEnterKey(e)) { void commit(); }
          if (isEscapeKey(e)) close();
        }}
      />
      <Pressable
        className="attr-cancel-btn"
        title={advanced ? t("Hide sharing") : t("Show sharing")}
        onClick={() => setAdvanced((v) => !v)}
      >
        {advanced ? "▴" : "▾"}
      </Pressable>
      {advanced && (
        <>
          <label className="attr-inheritable-toggle" title={t("Also show this field on items nested under this one")}>
            <Checkbox checked={inh} onChange={(e) => setShares(e.target.checked)} />
            {t("Shares to children")}
          </label>
        </>
      )}
      <Pressable disabled={saving} className="attr-save-btn" onClick={() => { void commit(); }}>✓</Pressable>
      <Pressable className="attr-cancel-btn" onClick={close}>✕</Pressable>
    </>
  );
}
