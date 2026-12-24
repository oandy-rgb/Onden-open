// The server's answer for a query block, kept current: asked once, then again whenever something changes (as a saved
// view does), so a block in a note updates by itself. Both blocks use it (OndenQueryBlock, OndenBaseBlock).
//
// The answer lives outside the component, keyed by what is asked: a rendered note is rebuilt whenever its notes change
// (MarkdownRenderer), and a block that asked from the start each time would flash, and under frequent changes never
// finish. So a rebuilt block shows the answer it had, and there is at most one ask per block text at a time: a change
// during it means one more afterwards, not a fresh start.

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { reads } from "../lib/data";
import { ApiError, readErrorBody, readWithDeadline } from "../lib/api";
import { useLiveRefetch } from "../lib/liveInvalidation";
import { registerModuleState } from "../lib/moduleState";

type BlockPage<T> = { rows: T[]; total: number; next: number | null };
type Answer = { result: BlockPage<unknown> | null; error: unknown };
type Entry = { answer: Answer | null; asking: boolean; again: boolean; listeners: Set<() => void> };

const entries = new Map<string, Entry>();
registerModuleState({ name: "blockQueries", scope: "workspace", clear: () => entries.clear() });

function entryOf(key: string): Entry {
  let entry = entries.get(key);
  if (!entry) entries.set(key, entry = { answer: null, asking: false, again: false, listeners: new Set() });
  return entry;
}

/** The rows, or null when no block shows them any more before the last page came. Each page has its deadline, so a
 *  request that never answers does not hold the block's next asks for good. */
async function fetchRows(body: string, everyPage: boolean, shown: () => boolean): Promise<BlockPage<unknown> | null> {
  const spec = JSON.parse(body) as Record<string, unknown>;
  const rows: unknown[] = [];
  let offset: number | null = (spec.offset as number | undefined) ?? 0;
  let page: BlockPage<unknown>;
  do {
    const asked = offset ? { ...spec, offset } : spec;
    page = await readWithDeadline(async (signal) => {
      const res = await reads.workspace.query(asked, signal);
      if (!res.ok) throw new ApiError(res.status, await readErrorBody(res));
      return await res.json() as BlockPage<unknown>;
    });
    rows.push(...page.rows);
    offset = everyPage ? page.next : null;
    if (offset !== null && !shown()) return null;
  } while (offset !== null);
  return { ...page, rows };
}

/** Ask for `key`, or note that one more ask is wanted when one is under way. A later ask that cannot reach the server
 *  keeps the rows shown; an answer that refuses replaces them. */
async function ask(key: string, body: string, everyPage: boolean): Promise<void> {
  const entry = entryOf(key);
  if (entry.asking) { entry.again = true; return; }
  entry.asking = true;
  do {
    entry.again = false;
    // Single try/catch around the WHOLE pipeline (fetch + body read/parse):
    // a truncated body makes res.json() throw too, and every failure must
    // exit the loading state into the error state — never a stuck spinner
    // or a stale result next to an error.
    try {
      const result = await fetchRows(body, everyPage, () => entry.listeners.size > 0);
      if (result) entry.answer = { result, error: null };
    } catch (error) {
      if (!entry.answer?.result || error instanceof ApiError) entry.answer = { result: null, error };
    }
    entry.listeners.forEach((listener) => listener());
  } while (entry.again && entry.listeners.size > 0);
  entry.asking = false;
  dropIfUnused(key, entry);
}

/** Forget an answer no block shows any more. Deferred: a rebuild removes and adds its block in one go. */
function dropIfUnused(key: string, entry: Entry): void {
  setTimeout(() => {
    if (entry.listeners.size === 0 && !entry.asking && entries.get(key) === entry) entries.delete(key);
  }, 0);
}

/** `body` as JSON (null: don't ask). `everyPage` follows `next` until the last page. */
export function useBlockQuery<T>(body: string | null, { everyPage = false }: { everyPage?: boolean } = {}) {
  const key = body === null ? null : `${everyPage ? "all" : "one"} ${body}`;
  const subscribe = useCallback((listener: () => void) => {
    if (key === null) return () => {};
    const entry = entryOf(key);
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); dropIfUnused(key, entry); };
  }, [key]);
  const answer = useSyncExternalStore(subscribe, () => (key === null ? null : entries.get(key)?.answer ?? null));

  const refetch = () => (key === null || body === null ? undefined : ask(key, body, everyPage));
  useEffect(() => {
    if (key !== null && body !== null) void ask(key, body, everyPage);
  }, [key, body, everyPage]);
  useLiveRefetch("changed", refetch, { collapseEcho: true, onVisible: true, onOnline: true });
  useLiveRefetch("membership", refetch);

  return {
    result: (answer?.result ?? null) as BlockPage<T> | null,
    error: answer?.error ?? null,
    loading: body !== null && answer === null,
  };
}
