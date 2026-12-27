// How much a wall-clock or CPU-time bound is stretched: 1, except under the changed-lines mutation gate
// (vitest.mutation.changedLines.config.ts), where Stryker's instrumentation slows the code by more than the bounds allow for
// and an assertion that is red now and green later fails the whole run. A bound stretched this way catches less there; `npm test`
// keeps it as written.
export const TIMING_SLACK = Number(process.env.ONDEN_TIMING_SLACK ?? 1);
