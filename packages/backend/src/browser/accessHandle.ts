// Writing to a file in the browser's own storage (OPFS) through a sync access handle, so that "written" means the file has the bytes.
//
// A browser with no room left does not always say so: Chromium 148 answers `write` with the full count and `flush` without an error, and the file stays as
// short as it was (seen with the storage quota used up, 2026-12-24). Taken at its word, the app says "saved" for notes that are gone at the next load. So the
// two calls are never used bare: whoever writes a file here ends with `flushTo`, which asks the file how long it is.

// Not in the Node typings the backend is checked with; the worker runtime has them.
export type SyncAccessHandle = {
  getSize(): number;
  truncate(size: number): void;
  read(data: Uint8Array, options: { at: number }): number;
  write(data: Uint8Array, options: { at: number }): number;
  flush(): void;
  close(): void;
};

/** The error a browser itself gives when it is out of room, so every caller has one case for both ways of being told. */
const outOfRoom = () => new DOMException("the browser did not store what was written", "QuotaExceededError");

/** Write `bytes` at `at`; returns where they end. Not stored until `flushTo` has returned. */
export function writeAll(handle: SyncAccessHandle, bytes: Uint8Array, at: number): number {
  let done = 0;
  while (done < bytes.byteLength) {
    const taken = handle.write(bytes.subarray(done), { at: at + done });
    if (!(taken > 0)) throw outOfRoom();
    done += taken;
  }
  return at + bytes.byteLength;
}

/** Hand what was written to the file system, and throw (QuotaExceededError) unless the file reaches `end`: the end of the last `writeAll`. A write over bytes
 *  the file already has cannot be told apart this way; files here only grow, or are cut to nothing first. */
export function flushTo(handle: SyncAccessHandle, end: number): void {
  handle.flush();
  if (handle.getSize() < end) throw outOfRoom();
}
