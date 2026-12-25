// One run of a program in the interpreter (QuickJS in WebAssembly): a fresh runtime with its memory, stack and time
// capped, the words of prelude.ts, the program, and the frame it described. The interpreter is given no function of the
// host, so a program can reach nothing: no page, no network, no storage, no timers.

import { shouldInterruptAfterDeadline, type QuickJSContext, type QuickJSHandle, type QuickJSWASMModule } from "quickjs-emscripten-core";
import { parseFrame, type Frame, type Inputs } from "./frame";
import { preludeFor, DREW_TOO_MUCH } from "./prelude";

const RUN_MS = 500;
const MEMORY_BYTES = 32 * 1024 * 1024;
const STACK_BYTES = 256 * 1024;
const PROGRAM_FILE = "program.js";

/** Why a run drew nothing. `unavailable`: the interpreter itself could not be loaded or failed. */
export type Failure = { ok: false; reason: "error" | "time" | "memory" | "too_much" | "unavailable"; line?: number };
export type RunResult = { ok: true; frame: Frame } | Failure;

type Thrown = { name?: string; message?: string; stack?: string };

function failure(context: QuickJSContext, handle: QuickJSHandle): Failure {
  const thrown = (context.dump(handle) ?? {}) as Thrown;
  handle.dispose();
  const line = Number(new RegExp(`${PROGRAM_FILE}:(\\d+)`).exec(String(thrown.stack))?.[1]) || undefined;
  if (thrown.name === DREW_TOO_MUCH) return { ok: false, reason: "too_much" };
  if (thrown.message === "interrupted") return { ok: false, reason: "time" };
  if (/out of memory|string too long|invalid string length|stack overflow/.test(String(thrown.message))) return { ok: false, reason: "memory" };
  return { ok: false, reason: "error", line };
}

/** Always answers. After a run that failed, throw the module away too (runner.ts ends the worker). */
export function interpret(quickjs: QuickJSWASMModule, source: string, inputs: Inputs, runMs = RUN_MS): RunResult {
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(MEMORY_BYTES);
  runtime.setMaxStackSize(STACK_BYTES);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + runMs));
  const context = runtime.newContext();
  try {
    const prelude = context.evalCode(preludeFor(inputs), "words.js");
    if (prelude.error) return failure(context, prelude.error);
    const output = prelude.value;
    const program = context.evalCode(source, PROGRAM_FILE);
    if (program.error) { output.dispose(); return failure(context, program.error); }
    program.value.dispose();
    const collected = context.callFunction(output, context.undefined);
    output.dispose();
    if (collected.error) return failure(context, collected.error);
    const json = context.getString(collected.value);
    collected.value.dispose();
    const frame = parseFrame(json);
    return frame ? { ok: true, frame } : { ok: false, reason: "too_much" };
  } catch {
    // The interpreter itself gave up (very deep recursion can overflow WebAssembly's own stack).
    return { ok: false, reason: "memory" };
  } finally {
    // After an out-of-memory run the interpreter may refuse to free itself; the caller ends its worker then anyway.
    try { context.dispose(); runtime.dispose(); } catch { /* the worker is ended after a failed run (runner.ts) */ }
  }
}
