// The file from another device, held across the one reload between "erase this device" and "take the file in"
// (browserApp/BringNotes.tsx). It is kept before anything is erased, so a browser that cannot hold it costs nothing; the erase
// leaves this database alone (lib/browserAppBridge.ts deletePageDatabases), and the screen drops it as soon as it has read it.

export const BROUGHT_FILE_DB = "onden-brought-file";
const STORE = "file";
const KEY = "file";

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(BROUGHT_FILE_DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const database = open.result;
      const transaction = database.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      // the commit, not the request, says it is kept
      transaction.oncomplete = () => { database.close(); resolve(request.result); };
      transaction.onabort = () => { database.close(); reject(transaction.error); };
    };
  });
}

export async function keepBroughtFile(file: Blob): Promise<void> {
  await run("readwrite", (store) => store.put(file, KEY));
}

/** The held file, and it is held no longer; null when there is none or it cannot be read. */
export async function takeBroughtFile(): Promise<Blob | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const file = await run<Blob | undefined>("readonly", (store) => store.get(KEY));
    if (file) await run("readwrite", (store) => store.delete(KEY));
    return file ?? null;
  } catch {
    return null;
  }
}
