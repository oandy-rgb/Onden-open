// A test's typing, written as ChangeSets, turned into the edits the page sends (the room's engine is Eg-walker: @onden/markdown/replay).

import { ChangeSet, Text } from "@codemirror/state";
import { liveEditOf, type LiveEdit } from "@onden/markdown/replay";
import type { RoomEngine } from "../../modules/collab/engine.js";

/** What a page that follows the room's engine says when it joins. */
export const FOLLOWS = ["eg-walker"];

/** `changes`, made against the room's text at `version`, as one edit of `client` made on every edit the room had then. */
export function editOf(engine: RoomEngine, client: string, changes: ChangeSet, version = engine.version): LiveEdit {
  const held = (engine.since(0) ?? []).map((u) => u.wire as LiveEdit);
  const n = held.filter((e) => e.id.startsWith(`${client}:`)).length + 1;
  return made(engine, client, n, held.slice(0, version), changes);
}

/** A list of `{changes}` (ChangeSets as JSON, one after another from the text at `version`), each made into the edit the page sends. Anything else a
 *  test sends goes through as it is, and so does everything when there is no room to make it for. */
export function asSent(engine: RoomEngine | undefined, client: string, version: number, updates: readonly unknown[]): unknown[] {
  if (!engine) return [...updates];
  const held = (engine.since(0) ?? []).map((u) => u.wire as LiveEdit);
  let n = held.filter((e) => e.id.startsWith(`${client}:`)).length;
  let seen = held.slice(0, version);
  return updates.map((update) => {
    const change = changeIn(update);
    if (!change) return update;
    const edit = made(engine, client, ++n, seen, change);
    seen = [...seen, edit];
    return { changes: edit };
  });
}

function made(engine: RoomEngine, client: string, n: number, seen: readonly LiveEdit[], change: ChangeSet): LiveEdit {
  const parents = seen.map((e) => e.id).filter((id) => !seen.some((e) => e.parents.includes(id)));
  const before = change.length === engine.doc.length ? engine.doc : Text.of(["\0".repeat(change.length)]);
  return liveEditOf(client, n, parents, change, before);
}

function changeIn(update: unknown): ChangeSet | null {
  try { return ChangeSet.fromJSON((update as { changes: unknown }).changes); } catch { return null; }
}
