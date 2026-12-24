// Putting a model's files on this server, safely: a fixed address, each file's size and sha256 known in advance.
// Every attempt writes into its own folder beside the final one, syncs each file to disk and checks what the disk then
// holds; renaming that folder to the model's name is the only thing that puts it in use. So two processes downloading
// at once cannot write into each other's files, and a folder under the model's name was whole when it got there.
// Knows nothing about what the files are for (services/embedder.ts names them).

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, open, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { log } from "../logger.js";
import { onBeforePoolEnd } from "../dbClose.js";

type ModelFile = { path: string; bytes: number; sha256: string };

export type ModelPackage = {
  /** The folder its files go in, under the model directory. */
  folder: string;
  /** Each file is fetched from `<baseUrl>/<path>`. */
  baseUrl: string;
  files: readonly ModelFile[];
};

/** Why a download failed, when it is something the owner can act on; `cannot_load`: the files are here and whole, and
 *  the model would not start (services/embedder.ts). */
type ModelProblem = "disk_full" | "no_network" | "cannot_load";

/** `received` and `total` are bytes. */
export type ModelDownload = { state: "absent" | "downloading" | "failed" | "ready"; received: number; total: number; reason?: ModelProblem };

/** No bytes for this long: the connection is dead. */
const STALL_MS = 60_000;
/** An attempt's folder nothing has written to for this long was left by a process that stopped. */
const LEFTOVER_MS = 10 * STALL_MS;
const MAX_REDIRECTS = 5;
/** Where the source may send a download on to (its file servers). */
const REDIRECT_HOSTS = /^huggingface\.co$|\.(hf\.co|huggingface\.co)$/;

type Attempt = { running: Promise<void> | null; received: number; stop: AbortController; reason?: ModelProblem };
/** By final folder. In memory: after a restart an unfinished download reads as absent. */
const attempts = new Map<string, Attempt>();

/** Stop whatever is downloading and wait until it has cleaned up. */
async function stopModelDownloads(): Promise<void> {
  for (const a of attempts.values()) a.stop.abort();
  await Promise.all([...attempts.values()].map((a) => a.running));
}

// Closing the database: what a finished download does next writes to it, so a running one is stopped
// (nothing half written stays; the owner starts it again).
onBeforePoolEnd("model-download", {
  pending: () => [...attempts.values()].filter((a) => a.running !== null).length,
  drain: stopModelDownloads,
});

export async function modelInstalled(root: string, pkg: ModelPackage): Promise<boolean> {
  for (const file of pkg.files) {
    const found = await stat(join(root, pkg.folder, file.path)).catch(() => null);
    if (found?.size !== file.bytes) return false;
  }
  return true;
}

export async function modelDownload(root: string, pkg: ModelPackage): Promise<ModelDownload> {
  const total = pkg.files.reduce((sum, f) => sum + f.bytes, 0);
  const attempt = attempts.get(join(root, pkg.folder));
  if (attempt?.running) return { state: "downloading", received: attempt.received, total };
  if (await modelInstalled(root, pkg)) return { state: "ready", received: total, total };
  if (!attempt) return { state: "absent", received: 0, total };
  return { state: "failed", received: 0, total, ...(attempt.reason ? { reason: attempt.reason } : {}) };
}

/** Start downloading, or join the download already running. `onInstalled` runs once the files are in place.
 *  The promise never rejects: a failure is read from `modelDownload` (and logged), and starting again retries. */
export function downloadModel(root: string, pkg: ModelPackage, onInstalled: () => Promise<void>): Promise<void> {
  const key = join(root, pkg.folder);
  const earlier = attempts.get(key);
  if (earlier?.running) return earlier.running;
  const attempt: Attempt = { running: null, received: 0, stop: new AbortController() };
  attempts.set(key, attempt);
  attempt.running = (async () => {
    try {
      await removeLeftovers(root, pkg);
      if (!(await modelInstalled(root, pkg))) await fetchInto(root, pkg, attempt);
      await onInstalled();
    } catch (err) {
      attempt.reason = problemOf(err);
      log.error("model", "download failed", { err });
    } finally {
      attempt.running = null;
    }
  })();
  return attempt.running;
}

/** fetch reports a connection that could not be made, or broke off, as a TypeError with its cause; a stalled one is
 *  aborted by fetchFile. */
function problemOf(err: unknown): ModelProblem | undefined {
  if (["ENOSPC", "EDQUOT"].includes((err as NodeJS.ErrnoException).code ?? "")) return "disk_full";
  if ((err instanceof TypeError && err.cause !== undefined) || (err as Error).name === "AbortError") return "no_network";
  return undefined;
}

/** For a model that would not load: if what is on the disk is not the package, take it away, so it reads as not
 *  downloaded and can be downloaded again. A whole one stays (the fault is elsewhere). True: it was taken away. */
export async function discardIfDamaged(root: string, pkg: ModelPackage): Promise<boolean> {
  const target = join(root, pkg.folder);
  if (attempts.get(target)?.running || (await holds(target, pkg))) return false;
  const aside = await mkdtemp(`${target}.partial-`);
  // Out of use in one step; removing it can take its time.
  await rename(target, join(aside, "damaged")).catch(ignoreMissing);
  await rm(aside, { recursive: true, force: true });
  attempts.delete(target);
  return true;
}

/** Clear the folders of attempts that stopped half way. Those still being written are left alone. */
export async function removeLeftovers(root: string, pkg: ModelPackage): Promise<void> {
  const names = await readdir(root).catch((err) => (ignoreMissing(err), [] as string[]));
  for (const name of names.filter((n) => n.startsWith(`${pkg.folder}.partial`))) {
    const path = join(root, name);
    if (Date.now() - (await lastWritten(path)) > LEFTOVER_MS) await rm(path, { recursive: true, force: true });
  }
}

function ignoreMissing(err: unknown): void {
  if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
}

/** The latest write anywhere under `path`; one that vanishes while being looked at counts as just written. */
async function lastWritten(path: string): Promise<number> {
  try {
    const found = await stat(path);
    if (!found.isDirectory()) return found.mtimeMs;
    const inside = await Promise.all((await readdir(path)).map((name) => lastWritten(join(path, name))));
    return Math.max(found.mtimeMs, ...inside);
  } catch (err) {
    ignoreMissing(err);
    return Date.now();
  }
}

async function sha256OfFile(path: string): Promise<string | null> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  } catch (err) {
    ignoreMissing(err);
    return null;
  }
  return hash.digest("hex");
}

/** Whether `folder` holds the package, by what is on the disk. */
async function holds(folder: string, pkg: ModelPackage): Promise<boolean> {
  for (const file of pkg.files) if ((await sha256OfFile(join(folder, file.path))) !== file.sha256) return false;
  return true;
}

async function fetchInto(root: string, pkg: ModelPackage, attempt: Attempt): Promise<void> {
  const target = join(root, pkg.folder);
  await mkdir(root, { recursive: true });
  const partial = await mkdtemp(`${target}.partial-`);
  try {
    for (const file of pkg.files) await fetchFile(`${pkg.baseUrl}/${file.path}`, join(partial, file.path), file, attempt);
    await putInPlace(partial, target, pkg);
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
}

async function putInPlace(partial: string, target: string, pkg: ModelPackage): Promise<void> {
  try {
    await rename(partial, target);
  } catch (err) {
    if (!["ENOTEMPTY", "EEXIST"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
    if (await holds(target, pkg)) return; // another process got there first
    // What is there is not the package: move it out of the way under an attempt's name, then ours in.
    const aside = await mkdtemp(`${target}.partial-`);
    await rename(target, join(aside, "damaged")).catch(ignoreMissing);
    await rm(aside, { recursive: true, force: true });
    await rename(partial, target);
  }
}

/** `url`, following redirects only to the source's own https hosts. */
async function get(url: string, signal: AbortSignal): Promise<Response> {
  let at = url;
  for (let hop = 0; ; hop++) {
    const res = await fetch(at, { signal, redirect: "manual" });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (location === null) return res;
    const to = new URL(location, at);
    // `port` is empty for the protocol's own (443).
    if (hop >= MAX_REDIRECTS || to.protocol !== "https:" || to.port !== "" || !REDIRECT_HOSTS.test(to.hostname)) throw new Error(`refusing to be redirected to ${to.protocol}//${to.host}`);
    await res.body?.cancel();
    at = to.href;
  }
}

async function fetchFile(url: string, path: string, expected: ModelFile, attempt: Attempt): Promise<void> {
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, attempt.stop.signal]);
  let stall = setTimeout(() => abort.abort(), STALL_MS);
  try {
    const res = await get(url, signal);
    if (!res.ok || !res.body) throw new Error(`${expected.path}: the server answered ${res.status}`);
    await mkdir(dirname(path), { recursive: true });
    const out = await open(path, "w");
    let bytes = 0;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        clearTimeout(stall);
        stall = setTimeout(() => abort.abort(), STALL_MS);
        bytes += value.byteLength;
        if (bytes > expected.bytes) throw new Error(`${expected.path}: larger than expected`);
        await out.writeFile(value); // the whole chunk, at the current position
        attempt.received += value.byteLength;
      }
      await out.sync(); // on the disk before it is checked, so a power cut cannot empty a file already in use
    } finally {
      await out.close();
    }
    if ((await sha256OfFile(path)) !== expected.sha256) throw new Error(`${expected.path}: not the expected file`);
  } finally {
    clearTimeout(stall);
  }
}
