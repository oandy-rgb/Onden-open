// How a device's own database steps of an exchange run (services/peerJoin.ts): inside the request that asked, or each through the host while the exchange
// waits for the centre between them (the schedule, the browser version's 「現在同步」).
import { thisDevice } from "./peerExchange.js";

/** Runs one database step: `straight` when the caller already runs on the host, else through it (backgroundJobs.ts runOnHost). */
export type StepRunner = <T>(step: () => Promise<T>) => Promise<T>;
export const straight: StepRunner = (step) => step();

/** `steps` with every call run through `run`, whatever it takes: no member is written out, so none can leave an argument behind. A member that does not answer
 *  a promise does not type-check (wrapped, it would answer one).
 *    const records = eachThrough(hubRowRecords, runOnHost); */
export function eachThrough<T extends { [K in keyof T]: (...args: never[]) => Promise<unknown> }>(steps: T, run: StepRunner): T {
  const each = Object.entries<(...args: never[]) => Promise<unknown>>(steps).map(([name, step]) => [name, (...args: never[]) => run(() => step(...args))]);
  return Object.fromEntries(each) as T;
}

/** This database's steps of the exchange (peerExchange.ts thisDevice), each run through `run`. The clock is not a step and stays a plain call: wrapped, it
 *  would answer a promise, and the clocks-apart check (an absolute difference) would never see the centre's clock as far off.
 *    const here = deviceThrough(workspaceId, runOnHost); */
export function deviceThrough(workspaceId: string, run: StepRunner): ReturnType<typeof thisDevice> {
  const { now, ...steps } = thisDevice(workspaceId);
  return { ...eachThrough(steps, run), now };
}
