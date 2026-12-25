// A write on a page whose writes count on this device (lib/hostCapabilities.ts "deviceSync"), sent by writeQueue.ts
// (submitWrite, and the writes an earlier page left). Only such a page sends one, so this loads on its first write there
// and is not in the boot JS.
import { noteLocalWrite } from "../liveInvalidation";
import { addToast } from "../appStore";
import { settleUnconfirmed } from "./syncStatus";
import { classifyWriteFailure, WriteStorageError, writeFailureMessage, reportWriteFailure, isHandledNoteExists } from "./writeErrors";
import { rememberUnconfirmedWrite, preserveDirectRejection, withoutRefusedBase, settleAcceptedSave } from "./writeRecovery";
import { sendWithDeadline, type WriteRequest, type WriteResult } from "./writeQueue";

/** Its backend is in this browser and answers with no network, so there is no queue row, no drain and no "queued" — the
 *  backend's answer is the acknowledgement (`where: "thisDevice"`; docs/architecture/proposals/local-node-account-mode-2026-12-07.md §3.2).
 *  A refusal keeps what was typed (preserveDirectRejection, in this browser's storage) and is never sent again. No answer
 *  at all means it was not saved on this device: a WriteStorageError, the request kept in recovery under its key for
 *  the person's retry or the next page (writeQueue.ts adoptUnconfirmedWrites). A sign-in or version refusal is thrown as it is, kept too. */
export async function sendHere<T>(request: WriteRequest, idemKey: string): Promise<WriteResult<T>> {
  const suppliedHeaders = new Headers(request.init?.headers);
  suppliedHeaders.delete("Idempotency-Key");
  const headers = { ...Object.fromEntries(suppliedHeaders.entries()), "Idempotency-Key": idemKey };
  try {
    noteLocalWrite();
    // Read now, after the saves before it in the lane were answered: a refusal among them changes its base.
    const sent = withoutRefusedBase({ ...request, idemKey });
    const value = await sendWithDeadline<T>(request.path, { ...request.init, method: request.method, body: sent.body ?? undefined, headers });
    noteLocalWrite();
    await settleAcceptedSave({ ...request, idemKey }, value);
    return { status: "accepted", value, where: "thisDevice" };
  } catch (error) {
    const kind = classifyWriteFailure(error);
    if (kind === "rejected") {
      if (!isHandledNoteExists(request, error)) {
        try { await preserveDirectRejection({ ...request, idemKey }, writeFailureMessage(error), error); }
        catch (storageError) { reportWriteFailure(storageError, addToast); }
      }
      throw error;
    }
    rememberUnconfirmedWrite({ ...request, idemKey });
    throw kind === "retryable" ? new WriteStorageError(error) : error;
  } finally {
    settleUnconfirmed(idemKey);
  }
}
