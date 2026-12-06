// Settings › 手寫 › 「我的貼紙」: a plain list of the person's stickers (name and set) with rename, move to another set and delete, and the ones in
// 「最近刪除的貼紙」 with put back and delete for good. The panel that browses and places stickers is a later batch; this list is how a saved sticker can
// be seen until then. Needs the server: the list is read when the row is drawn.
import { useCallback, useEffect, useState } from "react";
import { STICKER_LIMITS, stickerNameLength } from "@onden/markdown/ink";
import type { Sticker } from "@onden/contract";
import { stickerWriter, writeErrors } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { displayTitle, untitledTitle } from "../../lib/noteLabel";
import { confirmDialog } from "../../components/ConfirmDialog";
import { Button, TextField } from "../../components/ui";
import "./StickersSetting.css";

type Editing = { id: string; name: string; set: string };

export default function StickersSetting() {
  const t = useT();
  const [live, setLive] = useState<Sticker[] | null>(null);
  const [deleted, setDeleted] = useState<Sticker[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([stickerWriter.list(false), stickerWriter.list(true)]);
      setLive(a); setDeleted(b); setLoadError(null);
    } catch (error) {
      setLoadError(writeErrors.requestMessage(error, t("Could not load your stickers.")));
    }
  }, [t]);
  useEffect(() => { void load(); }, [load]);

  /** One write, then the list again; a failure is reported by the data layer and leaves what was typed. */
  const run = async (write: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    try { await write(); await load(); return true; }
    catch { return false; }
    finally { setBusy(false); }
  };

  const save = async (e: Editing, before: Sticker) => {
    if (stickerNameLength(e.name.trim()) > STICKER_LIMITS.nameChars || stickerNameLength(e.set.trim()) > STICKER_LIMITS.nameChars) return;
    const ok = await run(async () => {
      if (e.name.trim() !== before.name) await stickerWriter.rename(e.id, e.name);
      if (e.set.trim() !== before.set_name) await stickerWriter.moveToSet(e.id, e.set);
    });
    if (ok) setEditing(null);
  };
  const purge = async (s: Sticker) => {
    const sure = await confirmDialog(t("It cannot be brought back. What you already placed on pages stays."), {
      title: t("Delete this sticker for good?"), confirmLabel: t("Delete for good"), danger: true,
    });
    if (sure) await run(() => stickerWriter.purge(s.id));
  };

  if (loadError) return <p className="stickers-setting-note" role="alert">{loadError}</p>;
  if (!live) return <p className="stickers-setting-note">{t("Loading…")}</p>;
  const label = (s: Sticker) => displayTitle(s.name);
  const setLabel = (s: Sticker) => s.set_name || t("Unsorted");

  return (
    <div className="stickers-setting" data-testid="stickers-setting">
      <h4 className="stickers-setting-title">{t("My stickers")}</h4>
      {live.length === 0 && <p className="stickers-setting-note">{t("No stickers yet. Select an area on a handwriting page or board and press 「Save as sticker」.")}</p>}
      <ul className="stickers-setting-list">
        {live.map((s) => (
          <li key={s.id} className="stickers-setting-row" data-sticker-row>
            {editing?.id === s.id ? (
              <form className="stickers-setting-edit" onSubmit={(ev) => { ev.preventDefault(); void save(editing, s); }}>
                <TextField aria-label={t("Name")} value={editing.name} placeholder={untitledTitle()} disabled={busy} onChange={(ev) => setEditing({ ...editing, name: ev.target.value })} />
                <TextField aria-label={t("Sticker set")} value={editing.set} placeholder={t("Unsorted")} disabled={busy} onChange={(ev) => setEditing({ ...editing, set: ev.target.value })} />
                <Button size="sm" variant="primary" type="submit" disabled={busy}>{t("Save")}</Button>
                <Button size="sm" onClick={() => setEditing(null)} disabled={busy}>{t("Cancel")}</Button>
              </form>
            ) : (
              <>
                <span className="stickers-setting-name">{label(s)}</span>
                <span className="stickers-setting-set">{setLabel(s)}</span>
                <Button size="sm" onClick={() => setEditing({ id: s.id, name: s.name, set: s.set_name })} disabled={busy}>{t("Rename")}</Button>
                <Button size="sm" onClick={() => void run(() => stickerWriter.remove(s.id))} disabled={busy}>{t("Delete")}</Button>
              </>
            )}
          </li>
        ))}
      </ul>
      {deleted.length > 0 && (
        <>
          <h4 className="stickers-setting-title">{t("Recently deleted stickers")}</h4>
          <ul className="stickers-setting-list">
            {deleted.map((s) => (
              <li key={s.id} className="stickers-setting-row" data-sticker-deleted>
                <span className="stickers-setting-name">{label(s)}</span>
                <span className="stickers-setting-set">{setLabel(s)}</span>
                <Button size="sm" onClick={() => void run(() => stickerWriter.putBack(s.id))} disabled={busy}>{t("Put back")}</Button>
                <Button size="sm" variant="danger" onClick={() => void purge(s)} disabled={busy}>{t("Delete for good")}</Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
