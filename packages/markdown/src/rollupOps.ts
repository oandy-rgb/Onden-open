/** What a rollup field computes over the notes it gathers (a tag schema field's `rollup.op`): the server validates the
 *  schema against this list, the schema editor offers it, in this order. Part of the shared contract
 *  (re-exported by sharedContract.ts, `@onden/markdown/contract`). */
export const ROLLUP_OPS = ["count", "sum", "max", "min"] as const;
