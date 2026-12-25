// A program and its thread, as the block uses them: tell it what the person set, get frames back. It runs one run at a
// time and keeps only the newest inputs while busy (a dragged slider never queues up), ends the thread when a run
// takes too long or fails, and starts a fresh one for the next run.

import type { Inputs } from "./frame";
import type { RunResult } from "./interpret";
import type { FromWorker, ToWorker } from "./worker";

/** For loading the interpreter (the first run downloads it). */
const LOAD_MS = 20_000;
/** For one run, from the outside: the interpreter interrupts itself after interpret.ts RUN_MS, but not inside one long built-in call. */
const KILL_MS = 3000;

export type Program = {
  /** Runs the program again with these inputs; the answer arrives at `onResult`. */
  update(inputs: Inputs): void;
  /** Ends the thread. No answer arrives after this. */
  stop(): void;
};

const startWorker = () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });

export function createProgram(source: string, onResult: (result: RunResult) => void, start: () => Worker = startWorker): Program {
  let worker: Worker | null = null;
  let ready = false;
  let busy = false;
  let waiting: Inputs | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const end = () => {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
    ready = busy = false;
  };
  const answer = (result: RunResult) => {
    clearTimeout(timer);
    busy = false;
    if (!result.ok) { end(); waiting = null; }
    onResult(result);
    send();
  };
  const send = () => {
    if (!worker || !ready || busy || !waiting) return;
    const message: ToWorker = { source, inputs: waiting };
    waiting = null;
    busy = true;
    timer = setTimeout(() => answer({ ok: false, reason: "time" }), KILL_MS);
    worker.postMessage(message);
  };
  const boot = () => {
    try {
      worker = start();
    } catch {
      return answer({ ok: false, reason: "unavailable" });
    }
    timer = setTimeout(() => answer({ ok: false, reason: "unavailable" }), LOAD_MS);
    worker.onerror = () => answer({ ok: false, reason: "unavailable" });
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if ("result" in data) return answer(data.result);
      if (!data.ready) return answer({ ok: false, reason: "unavailable" });
      clearTimeout(timer);
      ready = true;
      send();
    };
  };

  return {
    update(inputs) {
      waiting = inputs;
      if (!worker) boot();
      else send();
    },
    stop() {
      waiting = null;
      end();
    },
  };
}
