// How the browser app read its saved copy before change records existed (snapshotStore.ts as of main 1fe92067, the version a
// rollback of the browser app goes back to), over the same fake OPFS directory and fake IndexedDB the tests use. Kept
// verbatim in what it decides — which pointer, which key, when it says "nothing saved" — so a test can show what an older
// app does with what this version leaves (docs/architecture/browser-app.md §12.1 "不降版、不蓋掉").
import type { StoreDirectory } from "../../browser/snapshotStore.js";

const SLOTS = ["slot-a", "slot-b"];

/** The older OPFS read: undefined = "nothing saved yet" (the older app then starts from the packaged database and saves over). */
export async function olderOpfsRead(directory: StoreDirectory): Promise<Blob | undefined> {
  let pointer: { slot: string; bytes: number; type: string } | undefined;
  try {
    const file = await (await directory.getFileHandle("current")).getFile();
    const parsed = JSON.parse(await file.text()) as { slot: string; bytes: number; type: string };
    pointer = SLOTS.includes(parsed.slot) && Number.isFinite(parsed.bytes) ? parsed : undefined;
  } catch {
    pointer = undefined;
  }
  if (!pointer) return undefined;
  const file = await (await directory.getFileHandle(pointer.slot)).getFile();
  if (file.size !== pointer.bytes) throw new Error("saved copy is incomplete");
  return new Blob([file], { type: pointer.type });
}

/** The older IndexedDB read (key "database"); undefined = "nothing saved yet". */
export async function olderIndexedDbRead(): Promise<Blob | undefined> {
  const open = indexedDB.open("onden-browser-app", 1);
  open.onupgradeneeded = () => { open.result.createObjectStore("copies"); };
  const db = await new Promise<IDBDatabase>((ok, fail) => { open.onsuccess = () => ok(open.result); open.onerror = () => fail(open.error); });
  try {
    const saved = await new Promise<{ bytes: ArrayBuffer; type: string } | undefined>((ok, fail) => {
      const request = db.transaction("copies", "readonly").objectStore("copies").get("database");
      request.onsuccess = () => ok(request.result as never);
      request.onerror = () => fail(request.error);
    });
    return saved ? new Blob([saved.bytes], { type: saved.type }) : undefined;
  } finally {
    db.close();
  }
}
