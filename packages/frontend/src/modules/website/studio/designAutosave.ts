// The design both website screens edit, and how it is saved. It is saved whole, so a save names the revision its
// draft started from — never whatever revision has reached this device since, which the server would take as
// "this draft has seen it" and let the draft replace it.
import { useCallback, useEffect, useRef, useState } from "react";
import { chromeRevision } from "@onden/site";
import { savedFor, type AutosaveStatus, type createAutosave } from "../../../lib/data";
import { hostCan } from "../../../lib/hostCapabilities";
import { randomUUID } from "../../../lib/uuid";
import { isDesignStale, type DesignRevisions } from "../websiteWriter";

type AutosaveSave = Parameters<ReturnType<typeof createAutosave>["schedule"]>[1];

const SAVE_STATUS_TEXT: Partial<Record<AutosaveStatus, string>> = {
  accepted: "Website changes saved", queued: "Website changes saved locally", saving: "Saving website changes…", error: "Website changes not saved",
};

/** The label of the autosave's state, as the English words the screens translate (undefined when idle). An acceptance on a
 *  page whose writes count on this device (lib/hostCapabilities.ts "deviceSync") is this device's, not the server's: it says
 *  kept here, and only where the browser promised to keep it (lib/data savedFor); otherwise the one not-kept sentence. */
export function saveStatusKey(status: AutosaveStatus): string | undefined {
  if (status !== "accepted" || !hostCan("deviceSync")) return SAVE_STATUS_TEXT[status];
  return savedFor({ status }) ? "Website changes kept on this device" : "In this browser, which has not promised to keep it, and not yet sent to your server and other devices.";
}

type Draft<D> = {
  /** The chrome stored on this device. */
  chrome: unknown;
  /** The design a chrome holds, as this screen edits it. */
  read: (chrome: unknown) => D;
  /** Whether two designs say the same thing, whatever their revision. */
  same: (a: D, b: D) => boolean;
  autosave: ReturnType<typeof createAutosave>;
  save: (design: D, revisions: DesignRevisions, options: { keepalive?: boolean }) => ReturnType<AutosaveSave>;
  /** The server's current chrome, put in place of this device's. */
  reload: () => Promise<unknown>;
};

/** The design on screen. A stored design saved elsewhere takes its place unless an edit made here has not been handed
 *  over yet (accepted, or queued on this device): that edit is then sent against its own revision, refused as stale,
 *  and replaced by the server's design (D119). `version` counts the replacements, for an editor that has to reload. */
export function useDesignDraft<D>(draft: Draft<D>) {
  const { chrome } = draft;
  const latest = useRef(draft); latest.current = draft;
  const [start] = useState(() => draft.read(chrome));
  const [design, setDesign] = useState(start);
  const [version, setVersion] = useState(0);
  const current = useRef(start);
  /** The stored revision the design on screen builds on: what the next save names. */
  const base = useRef(chromeRevision(chrome));
  /** Revisions this screen's unconfirmed saves started from. One showing up again is older than the design on screen. */
  const passed = useRef(new Set<string | null>());
  const unsent = useRef<D | null>(null);

  const show = useCallback((next: D) => { current.current = next; setDesign(next); }, []);
  const follow = useCallback((stored: unknown) => {
    const next = latest.current.read(stored);
    base.current = chromeRevision(stored);
    if (latest.current.same(next, current.current)) { current.current = next; return; }
    show(next); setVersion((v) => v + 1);
  }, [show]);

  useEffect(() => {
    if (unsent.current !== null || passed.current.has(chromeRevision(chrome))) return;
    follow(chrome);
  }, [chrome, follow]);

  // The save was refused as stale (the writer said so): show the server's design and drop the edits made on the old one.
  const reloadAfterConflict = useCallback(async () => {
    try {
      const stored = await latest.current.reload();
      unsent.current = null; passed.current.clear();
      follow(stored);
    } catch { /* not reached: the tab keeps its copy, and its next save is refused again and reloads */ }
  }, [follow]);

  const change = useCallback((move: (current: D) => D) => {
    const next = move(current.current);
    if (next === current.current) return;
    show(next);
    unsent.current = next;
    const { autosave } = latest.current;
    autosave.schedule("design", (options) => {
      const revisions = { base: base.current, rev: randomUUID() };
      base.current = revisions.rev; passed.current.add(revisions.base);
      const saving = latest.current.save(next, revisions, options);
      void saving.then((result) => {
        if (unsent.current === next) unsent.current = null;
        if (result.status === "accepted" && base.current === revisions.rev) passed.current.clear();
      }, (error: unknown) => {
        if (isDesignStale(error)) { autosave.supersede("design", reloadAfterConflict()); return; }
        // Not stored: the next save (or the retry) starts where this one did.
        if (base.current === revisions.rev) { base.current = revisions.base; passed.current.delete(revisions.base); }
      });
      return saving;
    });
  }, [show, reloadAfterConflict]);

  /** `change` for a whole design made elsewhere (a suggestion): the editor reloads. */
  const replace = useCallback((next: D) => { change(() => next); setVersion((v) => v + 1); }, [change]);

  return { design, version, change, replace };
}
