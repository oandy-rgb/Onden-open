// For arrays that grow with a note, a workspace or its history. `out.push(...items)` passes each item as a call
// argument, and past about 120,000 of them the call overflows the stack ("Maximum call stack size exceeded").
// The same goes for `splice(at, n, ...items)` and `Math.max(...items)` (`highest`, `lowest`).

/** `out.push(...items)`. */
export function appendAll<T>(out: T[], items: Iterable<T>): void {
  for (const item of items) out.push(item);
}

/** `target.splice(at, remove, ...items)`, without returning what was removed. */
export function spliceAll<T>(target: T[], at: number, remove: number, items: readonly T[]): void {
  const tail = target.splice(at);
  appendAll(target, items);
  for (let k = remove; k < tail.length; k++) target.push(tail[k]!);
}

/** `Math.max(least, ...values)`. */
export function highest(least: number, values: Iterable<number>): number {
  let max = least;
  for (const value of values) max = Math.max(max, value);
  return max;
}

/** `Math.min(most, ...values)`. */
export function lowest(most: number, values: Iterable<number>): number {
  let min = most;
  for (const value of values) min = Math.min(min, value);
  return min;
}
