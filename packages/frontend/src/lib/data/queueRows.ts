// The rows waiting to be sent, and what happens to one: the device's queue (lib/localDb) and the typing-to-send rows the device would not
// take (its storage is full, its worker died). Those say no words, so there is nothing for the person to recover: this page holds them and
// everything that reads the queue to send, count, move or order its rows asks here, so none of them has to know which kind a row is.
//
//   queueRows()            every row, in the order they were handed over; throws when the device's queue cannot be read
//   holdRow(note, row)     the device would not take this note's typing-to-send row: this page holds it (one per note)
//   letGoRow(note)         the device has the note's row now
//   removeRow(row, older)  it is dealt with (`older`: the rows it replaced leave in the same step)
//   countFailedSend(row)   one more failed send; answers how many
import { bumpPendingWriteAttempt, clearPendingWrite, getPendingWrites, type PendingWrite } from "../localDb";
import { handOf } from "../saveOrder";
import { registerModuleState } from "../moduleState";

const held = new Map<string, PendingWrite>();
const noteOf = (row: PendingWrite) => [...held].find(([, own]) => own === row)?.[0];

export const isHeldRow = (row: PendingWrite): boolean => noteOf(row) !== undefined;
export const holdsRows = (): boolean => held.size > 0;
export const holdsRowOf = (noteId: string): boolean => held.has(noteId);
export function holdRow(noteId: string, row: PendingWrite): void { held.set(noteId, row); }
export function letGoRow(noteId: string): void { held.delete(noteId); }

export async function queueRows(): Promise<PendingWrite[]> {
  const rows = [...await getPendingWrites()];
  for (const row of held.values()) {
    const next = rows.findIndex((other) => (handOf(other) ?? 0) > handOf(row)!);
    rows.splice(next < 0 ? rows.length : next, 0, row);
  }
  return rows;
}

export async function removeRow(row: PendingWrite, older: readonly PendingWrite[] = []): Promise<void> {
  const note = noteOf(row);
  if (note !== undefined) held.delete(note);
  else await (older.length ? clearPendingWrite(row.id, row.idem_key, older.map((write) => write.idem_key!)) : clearPendingWrite(row.id, row.idem_key));
}

export async function countFailedSend(row: PendingWrite): Promise<number> {
  return isHeldRow(row) ? (row.attempts += 1) : bumpPendingWriteAttempt(row.id, row.idem_key);
}

registerModuleState({ name: "queueRows.held", scope: "page", clear: () => held.clear() });
