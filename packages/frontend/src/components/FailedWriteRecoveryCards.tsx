// The cards of the recovery panel (FailedWriteRecovery.tsx shows them), split off the boot JS: most sessions never have one.
import { useCallback, useState } from "react";
import { copyText } from "../lib/clipboard";
import { X } from "lucide-react";
import { addToast, useAllNodes } from "../lib/appStore";
import { clampNoteTitle, ellipsize } from "@onden/markdown";
import { nodeIndexOf } from "../lib/nodeIndex";
import { targetIds } from "../lib/pendingWriteTargets";
import { untitledTitle } from "../lib/noteLabel";
import { noteWriter, writeErrors } from "../lib/data";
// Direct import: through the index Rollup warns of a cross-chunk cycle (lib/data/index.ts re-exports sync.ts).
// eslint-disable-next-line onden/module-entry
import { dataSync, recovery } from "../lib/data/sync";
import type { LostWrite } from "../lib/data";
import { useT } from "../lib/i18n";
import { randomUUID } from "../lib/uuid";
import { Button, Pressable, TopLayerPortal, layerClass } from "./ui";

/** How much of an input the panel draws. The whole input stays in recovery and 「複製」 copies all of it; drawing a long
 *  note's text in full (one copy per failed save) put millions of characters on the page (issue #2391). */
const SHOWN_CHARS = 4000;
const shownPart = (text: string) => ellipsize(text, SHOWN_CHARS);

/** The note a card's words belong to, by the name it has now (else the one the change carried). */
function CardNote({ write }: { write: LostWrite }) {
  const t = useT();
  const nodes = nodeIndexOf(useAllNodes());
  const note = targetIds(write, "node").map(id => nodes.get(id)).find(Boolean);
  // A note that is gone is named by the title the change carried, unless the text below already starts with it.
  const carried = write.noteText?.title;
  const title = note ? note.title || untitledTitle() : carried && !write.text.startsWith(carried) ? carried : "";
  return title ? <p className="fwr-note fwr-of">{t("Note: {title}", { title })}</p> : null;
}

// A queued save can be refused before sync delivers the deletion (or a later restore).
// Only cards with recoverable note text need to follow the workspace's notes.
function KeepAsNewNote({ write, busy, onKeep }: { write: LostWrite; busy: boolean; onKeep: (write: LostWrite) => Promise<void> }) {
  const t = useT();
  const nodes = nodeIndexOf(useAllNodes());
  if (!targetIds(write, "node").some(id => !nodes.has(id))) return null;
  return <Button type="button" variant="primary" disabled={busy} onClick={() => void onKeep(write)}>
    {t("Keep as a new note")}
  </Button>;
}

export default function FailedWriteRecoveryCards({ lost, collapsed, onCollapse }: {
  lost: LostWrite[]; collapsed: boolean; onCollapse: (collapsed: boolean) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState<Set<string>>(new Set());

  // One card stays locked until both the optional save and removal have settled.
  const finishRecovery = useCallback(async (id: string, saveAsNote?: { title: string; markdown: string }) => {
    setBusy(current => new Set(current).add(id));
    try {
      if (saveAsNote) {
        try { await noteWriter.create(saveAsNote); }
        catch { return; } // The writer reported why. Leave the copy available.
      }
      await recovery.remove(id);
    }
    catch (error) { writeErrors.report(error, addToast); }
    finally { setBusy(current => { const next = new Set(current); next.delete(id); return next; }); }
  }, []);

  const retry = useCallback(async (w: LostWrite) => {
    // Keep the recovery mirror during the asynchronous IndexedDB commit so a
    // reload while retrying cannot erase the only durable copy.
    const key = w.idemKey ?? randomUUID();
    if (!w.idemKey) recovery.setKey(w.id, key);
    if (!await recovery.requeue(w.method, w.path, w.body, key)) return;
    await finishRecovery(w.id);
    // Queued is not sent: send it now, or the text would wait for the next sync round with the entry already gone.
    await dataSync.flushQueue().catch(error => writeErrors.report(error, addToast));
  }, [finishRecovery]);

  // The note a refused save was meant for was deleted elsewhere: its text can still become a note of its own.
  const keepAsNewNote = useCallback(async (w: LostWrite) => {
    if (!w.noteText) return;
    const firstLine = w.noteText.markdown.trim().split("\n", 1)[0]!.trim();
    const title = clampNoteTitle((w.noteText.title ?? "").trim() || firstLine) || untitledTitle();
    await finishRecovery(w.id, { title, markdown: w.noteText.markdown });
  }, [finishRecovery]);

  const copy = useCallback((w: LostWrite) => copyText(w.text), []);

  if (collapsed) return (
    <TopLayerPortal>
      <div className={`${layerClass.fixed} failed-write-recovery fwr-collapsed`}>
        <Button type="button" variant="secondary" onClick={() => onCollapse(false)}>
          {t("Recovery inputs ({n})", { n: lost.length })}
        </Button>
      </div>
    </TopLayerPortal>
  );

  return (
    <TopLayerPortal>
      <div className={`${layerClass.fixed} failed-write-recovery`} role="alert" aria-live="assertive">
        <Button type="button" variant="secondary" className="fwr-collapse" onClick={() => onCollapse(true)}>
          {t("Minimize recovery panel")}
        </Button>
        {lost.map((w) => (
          <div key={w.id} className="fwr-card ui-surface--float">
            <div className="fwr-head">
              <span className="fwr-title">{t(w.rejection ? "This change was rejected" : "This change couldn't be saved")}</span>
              <Pressable
                type="button"
                className="fwr-dismiss"
                onClick={() => void finishRecovery(w.id)}
                disabled={busy.has(w.id)}
                aria-label={t(w.rejection ? "Remove recovery copy" : "Dismiss")}
                title={t(w.rejection ? "Remove recovery copy" : "Dismiss")}
              >
                <X size={16} />
              </Pressable>
            </div>
            <CardNote write={w} />
            {recovery.partly(w) && <p className="fwr-note fwr-partly">{t("Part of this is already in the note. Check the note before pasting.")}</p>}
            <p className="fwr-note">{t(w.unpersisted
              ? "Recovery storage is not confirmed. Copy this input before leaving; it will not be sent again automatically."
              : w.rejection && !w.text
              ? "Nothing you typed is in this change. Remove it when you no longer need it."
              : w.rejection
              ? "Your input is saved on this device and will not be sent again automatically. Copy it before removing this recovery copy."
              : "It wasn't queued and may be lost. Your text is below — try again or copy it somewhere safe.")}</p>
            {w.rejection && <p className="fwr-note">{w.rejection}</p>}
            {w.text && <pre className="fwr-content">{shownPart(w.text)}</pre>}
            {w.text.length > SHOWN_CHARS && <p className="fwr-note">{t("Only the beginning is shown here ({n} more characters). Copy to get all of it.", { n: w.text.length - SHOWN_CHARS })}</p>}
            <div className="fwr-actions">
              {!w.rejection && <Button type="button" variant="primary" onClick={() => void retry(w)}>
                {t("Try again")}
              </Button>}
              {w.rejection && w.noteText && <KeepAsNewNote write={w} busy={busy.has(w.id)} onKeep={keepAsNewNote} />}
              {w.text && <Button type="button" variant="secondary" onClick={() => void copy(w)}>
                {t("Copy to clipboard")}
              </Button>}
            </div>
          </div>
        ))}
      </div>
    </TopLayerPortal>
  );
}
