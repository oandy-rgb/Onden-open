// A view that puts note bodies on screen says so here, and nowhere else. A large workspace keeps bodies out of
// memory (lib/slimMode.ts): this reads the ones not here, and while the view is mounted the in-memory budget
// (syncEngine HYDRATED_BODY_BUDGET) does not take them back. A view that fetched them itself would, past the
// budget, take turns evicting and re-reading its own notes.

import { useEffect, useRef } from "react";
import { nodeNeedsBody } from "../lib/api";
import { getNode, useOnline, useSlimNoteIds } from "../lib/appStore";
import { dataSync } from "../lib/data";

export function useShownBodies(noteIds: ReadonlyArray<string | null | undefined>): void {
  const shown = noteIds.filter(Boolean).join(",");
  const missing = useSlimNoteIds(shown);
  const online = useOnline();
  useEffect(() => (shown ? dataSync.holdBodies(shown.split(",")) : undefined), [shown]);
  // Each note is asked for once while it stays missing (offline, or nothing to read); a reconnect asks again. The
  // device's own copy is read offline too.
  const asked = useRef({ online, ids: new Set<string>() });
  useEffect(() => {
    if (!missing) { asked.current.ids.clear(); return; }
    if (asked.current.online !== online) asked.current = { online, ids: new Set() };
    const tried = asked.current.ids;
    const wanted = missing.split(",");
    for (const id of tried) if (!wanted.includes(id)) tried.delete(id);
    let cancelled = false;
    void (async () => {
      for (const id of wanted) {
        if (cancelled) return;
        if (tried.has(id) || !nodeNeedsBody(getNode(id))) continue;
        tried.add(id);
        await dataSync.hydrateNode(id).catch(() => {});
      }
    })();
    return () => { cancelled = true; };
  }, [missing, online]);
}
