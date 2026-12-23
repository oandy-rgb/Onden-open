// How a design edit is saved, for both website screens: scheduled on the autosave under one key, and
// "dirty" until a save of exactly that edit has been accepted — only then does the screen follow the
// stored design again. A save refused as stale hands over to `onStale`, which reads the server's; nothing made from
// the old design is sent after that refusal (autosave.supersede).
import { savedFor, type AutosaveStatus, type createAutosave } from "../../../lib/data";
import { hostCan } from "../../../lib/hostCapabilities";
import { isDesignStale } from "../websiteWriter";

type AutosaveSave = Parameters<ReturnType<typeof createAutosave>["schedule"]>[1];
type Refs<D> = { dirty: { current: boolean }; sent: { current: D | null } };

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

export function queueDesignSave<D>(
  autosave: ReturnType<typeof createAutosave>, refs: Refs<D>, next: D,
  save: AutosaveSave, onStale: () => Promise<void>,
): void {
  refs.dirty.current = true; refs.sent.current = next;
  autosave.schedule("design", (options) => {
    const saving = save(options);
    void saving.then((result) => {
      // Saved and not edited since: follow the stored design again.
      if (result.status === "accepted" && refs.sent.current === next) { refs.dirty.current = false; refs.sent.current = null; }
    }, (error: unknown) => { if (isDesignStale(error)) autosave.supersede("design", onStale()); });
    return saving;
  });
}
