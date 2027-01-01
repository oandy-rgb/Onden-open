// A cheap database pre-test for notes that may carry a `{{function}}`; the words are judged by the parser
// (@onden/markdown functionBlocks), which also leaves out code.

import { blockFunctionNames, type BlockFunction } from "@onden/markdown/block-functions";

/** The pattern, for `text ~* $n`, of the opening of a `{{fn}}`. */
export const functionOpeningPattern = (fn: BlockFunction): string => `(\\{\\{|｛｛)\\s*(${blockFunctionNames(fn).join("|")})`;
