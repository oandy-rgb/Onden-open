import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/** A full garbage collection, before a memory reading. Test workers are not started with --expose-gc, so `global.gc` is undefined
 *  there; a reading without a collection counts garbage nobody holds, and how much there is depends on the machine. */
export function collectGarbage(): void {
  const exposed = (globalThis as { gc?: () => void }).gc;
  if (exposed) return exposed();
  setFlagsFromString("--expose-gc");
  (runInNewContext("gc") as () => void)();
}
