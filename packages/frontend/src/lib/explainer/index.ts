// Running a small untrusted program: give it the source, get frames to draw. The interpreter itself stays in the worker
// (worker.ts) and is not reachable from here, so importing this pulls none of it into the page.
export { createProgram, type Program } from "./runner";
export { LIMITS, type Align, type Color, type Control, type Frame, type Inputs, type Item, type Shape, type Style } from "./frame";
export type { Failure, RunResult } from "./interpret";
