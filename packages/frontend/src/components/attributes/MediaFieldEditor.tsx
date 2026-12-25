import { runBackgroundWrite, uploadMedia } from "../../lib/data";
// Media (file or URL) editor — paste a URL or click to upload via /api/media.
// Extracted from NodeAttributesPanel.tsx during Day 6 panel decomposition.
//
// Stored value is the URL either way; downstream consumers (renderers)
// don't need to know which path it came from.

import { useCallback, useState } from "react";
import { useFieldDraft } from "../../hooks/useFieldDraft";
import { useT } from "../../lib/i18n";
import { isEnterKey } from "../../lib/keys";
import { Pressable, TextField } from "../ui";
import { appendToBody, createElement } from "../../lib/documentAccess";

export function MediaFieldEditor({
  value, onSave,
}: {
  value: string;
  /** `base`: the box's text a typed URL was edited from; an upload has none. */
  onSave: (next: string, base?: string) => Promise<void> | void;
}) {
  const t = useT();
  const [uploading, setUploading] = useState(false);
  // The URL is typed into a local draft and saved once, on blur or Enter.
  // Saving every keystroke while the box was refilled from each save's result
  // stored fragments like "hts/og" (GAP-133).
  const draft = useFieldDraft<typeof onSave>({
    target: onSave, targetKey: "media", committed: value,
    commit: (save, url, { base }) => save(url, base),
  });
  const commit = () => { void (draft.status === "rejected" ? draft.retry() : draft.flush()); };

  const handleUpload = useCallback(async () => {
    return new Promise<void>((resolve) => {
      const input = createElement("input");
      input.type = "file";
      input.style.display = "none";
      appendToBody(input);
      input.onchange = async () => {
        try {
          const file = input.files?.[0];
          if (!file) { resolve(); return; }
          setUploading(true);
          // A failed upload is reported (it used to end silently).
          await onSave(await uploadMedia(file));
        } catch (error) {
          runBackgroundWrite(Promise.reject(error));
        } finally {
          input.remove();
          setUploading(false);
          resolve();
        }
      };
      input.click();
    });
  }, [onSave]);

  return (
    <div className="attr-media-editor">
      <TextField
        className="attr-input attr-input--value"
        type="url"
        placeholder={t("URL or upload →")}
        value={draft.text}
        onChange={(e) => draft.edit(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (isEnterKey(e)) commit(); }}
      />
      <Pressable
        className="attr-media-upload"
        onClick={() => void handleUpload()}
        disabled={uploading}
        title={t("Upload a file")}
      >
        {uploading ? "…" : "📎"}
      </Pressable>
    </div>
  );
}
