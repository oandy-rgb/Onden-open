// What an AI is not shown of a note by default, whichever tool read it: the harness's one rule, applied to every tool
// result in callTool (services/agentTools/registry.ts) — MCP, the API run and /api/mcp all dispatch through it — so a
// tool that starts returning attributes cannot forget it.
//
// Today that is the note's place (PLACE_ATTR): where someone was is the person's, not material for a model. A
// withheld key is dropped wherever an attribute appears in a result: a `{ key, value }` row of an attribute list
// (getNode), or a key of a record of attributes (queryView's rows, any `frontmatter`).

import { PLACE_ATTR } from "@onden/markdown/contract";

const WITHHELD = new Set<string>([PLACE_ATTR]);

/** Whether an attribute key is kept from an AI. */
export const isWithheldFromAi = (key: string): boolean => WITHHELD.has(key);

const isAttributeRow = (value: unknown): value is { key: string } =>
  !!value && typeof value === "object" && typeof (value as { key?: unknown }).key === "string" && "value" in value;

/** `result` without any withheld attribute. Plain data only (tool results are JSON); a value is returned as it is when
 *  nothing in it is withheld. Depth-bounded: tool results are a few levels deep. */
export function withoutAiWithheld<T>(result: T, depth = 0): T {
  if (depth > 12 || result === null || typeof result !== "object") return result;
  if (Array.isArray(result)) {
    let changed = false;
    const out: unknown[] = [];
    for (const item of result) {
      if (isAttributeRow(item) && isWithheldFromAi(item.key)) { changed = true; continue; }
      const next = withoutAiWithheld(item, depth + 1);
      if (next !== item) changed = true;
      out.push(next);
    }
    return (changed ? out : result) as T;
  }
  if (Object.getPrototypeOf(result) !== Object.prototype) return result;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(result)) {
    if (isWithheldFromAi(key)) { changed = true; continue; }
    const next = withoutAiWithheld(value, depth + 1);
    if (next !== value) changed = true;
    out[key] = next;
  }
  return (changed ? out : result) as T;
}
