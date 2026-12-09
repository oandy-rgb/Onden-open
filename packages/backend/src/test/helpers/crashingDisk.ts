// A fake OPFS directory for the browser worker's store (src/browser/snapshotStore.ts StoreDirectory) that can die part way
// through anything, the way a killed tab or a phone that drops the page does.
//
// What is on the disk is only what a handle flushed (or a remove did). When the "power goes" (after `budget` operations), the
// writes a handle had not yet flushed may each have reached the disk or not, in order, and the last one that did may be
// torn (only a prefix of its bytes): an adversary as harsh as the storage contract allows. Every call after that throws.
import type { StoreDirectory } from "../../browser/snapshotStore.js";
import type { Rng } from "./distSim/rng.js";

export class Crashed extends Error {
  constructor() { super("the page was killed"); }
}

type Op = { kind: "write"; at: number; bytes: Uint8Array } | { kind: "truncate"; size: number };

/** A file's bytes with room to grow (an image is thousands of small appends). */
type DiskFile = { buffer: Uint8Array; length: number };
const bytesOf = (file: DiskFile | undefined) => (file ? file.buffer.subarray(0, file.length) : new Uint8Array(0));

/** What stays on the disk across "restarts": a map of file name to bytes. */
export class CrashingDisk {
  private readonly files = new Map<string, DiskFile>();
  /** Which file the operation that died was on, one entry per death (what the test reports it hit). */
  readonly deaths: string[] = [];

  /** A directory over this disk that dies after `budget` operations (Infinity: never). */
  /** Another disk with the same bytes (to kill the same save at every possible moment, one copy each). */
  clone(): CrashingDisk {
    const copy = new CrashingDisk();
    for (const [name, file] of this.files) copy.files.set(name, { buffer: bytesOf(file).slice(), length: file.length });
    return copy;
  }

  directory(rng: Rng, budget = Infinity): StoreDirectory & { crashed(): boolean; kill(): void; used(): number } {
    let left = budget;
    let used = 0;
    let dead = false;
    const open = new Set<{ pending: Op[]; name: string }>();
    const files = this.files;
    const deaths = this.deaths;
    const apply = (name: string, op: Op, tear = false) => {
      const file = files.get(name) ?? { buffer: new Uint8Array(0), length: 0 };
      files.set(name, file);
      const size = op.kind === "truncate" ? op.size : Math.max(file.length, op.at + op.bytes.byteLength);
      if (size > file.buffer.byteLength) {
        const grown = new Uint8Array(Math.max(size, file.buffer.byteLength * 2));
        grown.set(file.buffer.subarray(0, file.length));
        file.buffer = grown;
      }
      if (op.kind === "truncate") {
        file.buffer.fill(0, Math.min(file.length, op.size), Math.max(file.length, op.size));
        file.length = op.size;
        return;
      }
      const bytes = tear ? op.bytes.subarray(0, rng.int(op.bytes.byteLength + 1)) : op.bytes;
      if (op.at > file.length) file.buffer.fill(0, file.length, op.at);
      file.buffer.set(bytes, op.at);
      file.length = Math.max(file.length, op.at + bytes.byteLength);
    };
    // Unflushed writes of a handle: each reached the disk or not, in order; the last one that did may be torn.
    const settle = (handle: { pending: Op[]; name: string }) => {
      const reached = rng.int(handle.pending.length + 1);
      for (let i = 0; i < reached; i++) apply(handle.name, handle.pending[i], i === reached - 1 && rng.chance(0.5));
      handle.pending = [];
    };
    const die = (): never => {
      dead = true;
      for (const handle of open) settle(handle);
      open.clear();
      throw new Crashed();
    };
    const step = (name: string) => {
      if (dead) throw new Crashed();
      used++;
      if (--left < 0) { deaths.push(name); die(); }
    };
    return {
      crashed: () => dead,
      /** The page goes away now (a round that did not crash on its own ends like this too). */
      kill: () => { if (!dead) { try { die(); } catch { /* Crashed */ } } },
      /** Operations made so far (a run with no budget measures how many a save takes). */
      used: () => used,
      async getFileHandle(name, options) {
        step(name);
        if (!files.has(name)) {
          if (!options?.create) throw Object.assign(new Error(`${name} not found`), { name: "NotFoundError" });
          files.set(name, { buffer: new Uint8Array(0), length: 0 });
        }
        return {
          async getFile() { step(name); return new Blob([bytesOf(files.get(name)).slice()]); },
          async createSyncAccessHandle() {
            step(name);
            const handle = { pending: [] as Op[], name };
            open.add(handle);
            const size = () => {
              let n = files.get(name)?.length ?? 0;
              for (const op of handle.pending) n = op.kind === "truncate" ? op.size : Math.max(n, op.at + op.bytes.byteLength);
              return n;
            };
            return {
              getSize: () => { step(name); return size(); },
              truncate: (s: number) => { step(name); handle.pending.push({ kind: "truncate", size: s }); },
              read: () => { throw new Error("not used"); },
              write: (data: Uint8Array, { at }: { at: number }) => { step(name); handle.pending.push({ kind: "write", at, bytes: data.slice() }); return data.byteLength; },
              flush: () => { step(name); for (const op of handle.pending) apply(name, op); handle.pending = []; },
              // Closing does not flush: what was not flushed may have reached the disk, or not.
              close: () => { settle(handle); open.delete(handle); },
            };
          },
        };
      },
      async removeEntry(name) {
        step(name);
        files.delete(name);
      },
    };
  }
}
