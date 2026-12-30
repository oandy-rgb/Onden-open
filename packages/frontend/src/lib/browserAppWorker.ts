// The page's end of the worker: send a request, get back a Response whose body streams in.
// Messages: packages/markdown/src/browserBridge.ts. The worker: packages/backend/src/browser/worker.ts.

import type { BootFailureKind, BridgeSaveState, FromWorker, ToWorker } from "@onden/markdown";

export type JoinFileResult =
  | { ok: true; pages: number; rows: number; history: "done" | "arriving" | "missing"; historyScope: "all" | "body"; historyLeftOut: number; historyRefused: string | null }
  | { ok: false; status: number; error: string | null; detail: string | null; kept: boolean };
export type ReadyInfo = Extract<FromWorker, { t: "ready" }>;
/** The step a start has entered (`browserBridge.ts` `BootPhase`), read off the message so the markdown root entry stays as it was. */
export type BootPhase = Extract<FromWorker, { t: "boot-phase" }>["phase"];
/** The second copy of notes a browser holds (`browserBridge.ts` `BrowserOtherCopy`), read off the message as `BootPhase` is. */
export type BrowserOtherCopy = Extract<FromWorker, { t: "boot-failed" }>["otherCopy"];

/** The worker ended while a file was being taken in (it crashed or the system took it): no answer will come. The screen goes through the same
 *  "it was cut off" path as a closed page (reload; the marker in browserApp/bringNotes.ts says the join was running). */
class WorkerLost extends Error {
  constructor() { super("the worker ended"); }
}

/** The worker could not start; `kind` says which way out to offer (browserApp/BrowserAppShell). */
export class WorkerStartFailure extends Error {
  /** `otherCopy`: the second copy of notes this browser holds, which the failure screen can open instead. */
  constructor(readonly kind: BootFailureKind, message: string, readonly otherCopy: BrowserOtherCopy = "none") {
    super(message);
  }
}

export type WorkerClient = {
  /** Resolves when the database is open and the person is signed in; rejects with a sentence if it could not start. */
  ready: Promise<ReadyInfo>;
  request(request: Request): Promise<Response>;
  /** Write the database to the browser's storage now (the page is going away). */
  flush(): Promise<void>;
  /** Forget the saved copy; the next start begins from the packaged database. */
  reset(): Promise<void>;
  /** Open this browser's other copy of the notes from the next start on (nothing is erased); the caller reloads. Works after a failed
   *  start. Rejects when the switch could not be recorded: then nothing changed and this page goes on saving. */
  useOtherCopy(): Promise<void>;
  /** The saved copy as stored (a database image, not notes); null when there is none; "unreadable" when what is stored
   *  cannot be read at all. Works after a failed start.
   *  `complete: false`: the latest saved changes could not be applied, so `file` is an older copy without them. */
  exportCopy(): Promise<{ file: Blob; complete: boolean } | null | "unreadable">;
  /** Take the file another device made into this (empty) copy. Resolves once it is taken in and saved here, or refused; `onProgress`
   *  hears how much of the file has been read. While it runs the worker answers nothing else (it holds its queue). Rejects with `WorkerLost` when the worker ends first. */
  joinFile(file: Blob, onProgress: (readBytes: number, totalBytes: number) => void): Promise<JoinFileResult>;
  onSaveState(listener: (state: BridgeSaveState) => void): () => void;
  lastSaveState(): BridgeSaveState | null;
  /** Stop the worker now, as closing the page would: it lets go of the saved copy, and what it had not written there yet
   *  is in its log, which the next start replays. */
  end(): void;
};

type Pending = {
  resolve(response: Response): void;
  reject(error: unknown): void;
  body?: ReadableStreamDefaultController<Uint8Array>;
};

const NO_BODY = new Set([101, 204, 205, 304]);

/** Waits before the worker's program is asked for again, when it did not load. */
const RELOAD_WAITS_MS = [500, 2_000, 5_000];

const CAN_DOWNLOAD_MS = 20_000;
/** Whether the program can be had at all now; asked once the tries are used up, to say which of the two went wrong. */
const downloads = (url: URL) => fetch(url, { signal: AbortSignal.timeout(CAN_DOWNLOAD_MS) }).then(async (response) => { await response.arrayBuffer(); return response.ok; }).catch(() => false);

/** `onReplayProgress`: the start is re-running changes a closed page left in the log (`done` of `total`). `onBootPhase`: the start entered its next step. */
export function startWorkerClient(workerUrl: URL, onReplayProgress?: (done: number, total: number) => void, onBootPhase?: (phase: BootPhase) => void): WorkerClient {
  let worker: Worker;
  // What is sent before the worker's first word waits here: a worker whose program did not load takes its messages with it.
  let unsent: Array<[ToWorker, Transferable[]]> | null = [];
  let ended = false;
  let nextId = 1;
  const pending = new Map<number, Pending>();
  const done = new Map<number, (failed: boolean) => void>();
  const copies = new Map<number, (data: ArrayBuffer | null, complete: boolean, unreadable: boolean) => void>();
  const joins = new Map<number, { progress: (readBytes: number, totalBytes: number) => void; finish: (result: JoinFileResult) => void; lost: (error: Error) => void }>();
  const listeners = new Set<(state: BridgeSaveState) => void>();
  let saveState: BridgeSaveState | null = null;
  let resolveReady!: (info: ReadyInfo) => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<ReadyInfo>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });

  const send = (message: ToWorker, transfer: Transferable[] = []) => { if (unsent) unsent.push([message, transfer]); else worker.postMessage(message, transfer); };

  const heard = (event: MessageEvent<FromWorker>) => {
    if (unsent) {
      const waiting = unsent;
      unsent = null;
      for (const [message, transfer] of waiting) worker.postMessage(message, transfer);
    }
    const message = event.data;
    switch (message.t) {
      case "ready": resolveReady(message); return;
      case "boot-phase": onBootPhase?.(message.phase); return;
      case "replay-progress": onReplayProgress?.(message.done, message.total); return;
      case "boot-failed": rejectReady(new WorkerStartFailure(message.kind, message.message, message.otherCopy)); return;
      case "copy": copies.get(message.id)?.(message.data, message.complete, message.unreadable); copies.delete(message.id); return;
      case "save-state":
        saveState = message.state;
        for (const listener of listeners) listener(message.state);
        return;
      case "join-progress": joins.get(message.id)?.progress(message.readBytes, message.totalBytes); return;
      case "join-result": {
        const { t: _kind, id: _id, ...result } = message;
        joins.get(message.id)?.finish(result);
        joins.delete(message.id);
        return;
      }
      case "done": done.get(message.id)?.(message.failed === true); done.delete(message.id); return;
      case "head": {
        const entry = pending.get(message.id);
        if (!entry) return;
        const body = NO_BODY.has(message.status) ? null : new ReadableStream<Uint8Array>({ start: (controller) => { entry.body = controller; } });
        entry.resolve(new Response(body, { status: message.status, statusText: message.statusText, headers: message.headers }));
        if (!body) pending.delete(message.id);
        return;
      }
      case "chunk": pending.get(message.id)?.body?.enqueue(new Uint8Array(message.data)); return;
      case "end": pending.get(message.id)?.body?.close(); pending.delete(message.id); return;
      case "failed": {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        if (entry?.body) entry.body.error(new TypeError(message.message));
        else entry?.reject(new TypeError("Failed to fetch"));
      }
    }
  };
  const workerLost = () => { for (const join of joins.values()) join.lost(new WorkerLost()); joins.clear(); };
  const failStart = (kind: BootFailureKind) => { rejectReady(new WorkerStartFailure(kind, "the worker could not be loaded")); workerLost(); };
  const open = (tried: number) => {
    if (ended) return;
    worker = new Worker(workerUrl, { type: "module" });
    worker.onmessage = heard;
    worker.onmessageerror = workerLost;
    worker.onerror = (event) => {
      // An error with words is the program's own; one without, before its first word, is a program that did not load.
      if (!unsent || event.message) { failStart("other"); return; }
      const wait = RELOAD_WAITS_MS[tried];
      if (wait === undefined) void downloads(workerUrl).then((can) => failStart(can ? "other" : "not-downloaded"));
      else setTimeout(() => open(tried + 1), wait);
    };
  };
  open(0);

  async function request(request: Request): Promise<Response> {
    const id = nextId++;
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const body = method === "GET" || method === "HEAD" ? null : await request.arrayBuffer();
    return new Promise<Response>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      request.signal.addEventListener("abort", () => {
        const entry = pending.get(id);
        pending.delete(id);
        send({ t: "cancel", id });
        const abort = new DOMException("The operation was aborted.", "AbortError");
        if (entry?.body) entry.body.error(abort); else entry?.reject(abort);
      }, { once: true });
      send({ t: "request", id, method, path: url.pathname + url.search, headers: [...request.headers.entries()], body }, body ? [body] : []);
    });
  }

  const roundTrip = (t: "flush" | "reset" | "use-other-copy") => new Promise<void>((resolve, reject) => {
    const id = nextId++;
    done.set(id, (failed) => (failed ? reject(new Error(`${t} could not be done`)) : resolve()));
    send({ t, id });
  });

  return {
    ready,
    request,
    flush: () => roundTrip("flush"),
    reset: () => roundTrip("reset"),
    useOtherCopy: () => roundTrip("use-other-copy"),
    exportCopy: () => new Promise<{ file: Blob; complete: boolean } | null | "unreadable">((resolve) => {
      const id = nextId++;
      copies.set(id, (data, complete, unreadable) => resolve(data ? { file: new Blob([data], { type: "application/x-tar" }), complete } : unreadable ? "unreadable" : null));
      send({ t: "export-copy", id });
    }),
    joinFile: (file, progress) => new Promise<JoinFileResult>((finish, lost) => {
      const id = nextId++;
      joins.set(id, { progress, finish, lost });
      send({ t: "join-file", id, file });
    }),
    onSaveState(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    lastSaveState: () => saveState,
    end: () => { ended = true; worker.terminate(); },
  };
}
