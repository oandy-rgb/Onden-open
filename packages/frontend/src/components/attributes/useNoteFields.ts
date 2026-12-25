// What a note's fields are now, for any place that shows them.
//
// The values are the store's (`ContentNode.attrs`): this device's edits and other devices' changes both land there,
// and the fields under the title read the same. The server is asked only for what the store does not hold: each
// field's type and "shares to children" flag, what a parent shares down, and the calculated values.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NodeAttribute } from "../../lib/api";
import { useNode, useRelationsMissing } from "../../lib/appStore";
import { reads, usePendingWrites } from "../../lib/data";
import type { InheritedAttr, RollupAttr } from "./utils";

type NoteField = NodeAttribute & {
  /** False for a value that arrived before its type and flags were read: show it, do not write it back. */
  described: boolean;
};

type Read = { nodeId: string; own: NodeAttribute[]; inherited: InheritedAttr[]; rollups: RollupAttr[] };
const NOTHING: Read = { nodeId: "", own: [], inherited: [], rollups: [] };

export function useNoteFields(nodeId: string) {
  const stored = useNode(nodeId)?.attrs;
  // A warm start fills the store's maps a moment after the note list; until then a missing key says nothing.
  const storeFilling = useRelationsMissing();
  const [read, setRead] = useState<Read>(NOTHING);
  const storedRef = useRef(stored);
  storedRef.current = stored;
  // Stale-response guard: an answer for an earlier note or an earlier value never replaces a newer read.
  const generation = useRef(0);

  const reload = useCallback(async () => {
    if (!nodeId) return;
    const mine = ++generation.current;
    let next: Read;
    try {
      next = { nodeId, ...await reads.notes.attributePanel<InheritedAttr, RollupAttr>(nodeId) };
    } catch {
      // Offline: the local copy of each row keeps its type and flag. A row shown as plain text here would be written
      // back as text, not shared.
      const own = await Promise.all(Object.entries(storedRef.current ?? {}).map(async ([key, value]) => {
        const record = await reads.notes.attributeRecord(nodeId, key).catch(() => null);
        return { key, value, value_type: record?.value_type ?? "text", is_inheritable: record?.is_inheritable ?? false, source: record?.source ?? "ui" };
      }));
      next = { nodeId, own: own as NodeAttribute[], inherited: [], rollups: [] };
    }
    if (mine === generation.current) setRead(next);
  }, [nodeId]);

  // Read again when the note's values change (a new field needs its type, calculated values move), and when waiting
  // changes go out (the server's answer may differ from what this device held).
  const version = JSON.stringify(Object.entries(stored ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  useEffect(() => { void reload(); }, [reload, version]);
  const waiting = usePendingWrites();
  const waitingBefore = useRef(waiting);
  useEffect(() => {
    if (waiting < waitingBefore.current) void reload();
    waitingBefore.current = waiting;
  }, [waiting, reload]);

  const current = read.nodeId === nodeId ? read : NOTHING;
  const own = useMemo<NoteField[]>(() => {
    const described = new Map(current.own.map((row) => [row.key, row]));
    // Without the note in the store (or while it fills), what was read is all there is for a key the store lacks.
    const values = new Map<string, string>(stored && !storeFilling ? [] : current.own.map((row) => [row.key, row.value]));
    for (const [key, value] of Object.entries(stored ?? {})) values.set(key, value);
    return [...values].map(([key, value]) => {
      const row = described.get(key);
      return row ? { ...row, value, described: true }
        : { key, value, value_type: "text", is_inheritable: false, source: "ui", described: false } as NoteField;
    });
  }, [current, stored, storeFilling]);

  return { own, inherited: current.inherited, rollups: current.rollups, loading: read.nodeId !== nodeId, reload };
}
