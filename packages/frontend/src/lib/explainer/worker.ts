// The thread a program runs on. Loaded only when somebody presses Run; runner.ts ends it when a run takes too long.
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-singlefile-browser-release-sync";
import { interpret, type RunResult } from "./interpret";
import type { Inputs } from "./frame";

export type ToWorker = { source: string; inputs: Inputs };
export type FromWorker = { ready: boolean } | { result: RunResult };

const scope = self as unknown as { postMessage: (message: FromWorker) => void; onmessage: ((event: MessageEvent<ToWorker>) => void) | null };

newQuickJSWASMModuleFromVariant(variant).then((quickjs) => {
  scope.onmessage = ({ data }) => scope.postMessage({ result: interpret(quickjs, data.source, data.inputs) });
  scope.postMessage({ ready: true });
}, () => scope.postMessage({ ready: false }));
