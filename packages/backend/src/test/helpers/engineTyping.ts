import { afterAll, beforeAll } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import { liveEditOf, type LiveEdit } from "@onden/markdown/replay";
import type { RoomEngine } from "../../modules/collab/engine.js";
import type { CollabEngineKind } from "../../services/collabFlag.js";

export const ENGINES = ["eg-walker", "ot"] as const satisfies readonly CollabEngineKind[];
/** What a page that follows every engine says when it joins. */
export const FOLLOWS = ["eg-walker"];

/** The rooms of this describe run `kind`. */
export function runsEngine(kind: CollabEngineKind): void {
  let before: string | undefined;
  beforeAll(() => { before = process.env.ONDEN_COLLAB_ENGINE; process.env.ONDEN_COLLAB_ENGINE = kind; });
  afterAll(() => { if (before === undefined) delete process.env.ONDEN_COLLAB_ENGINE; else process.env.ONDEN_COLLAB_ENGINE = before; });
}

/** A test's typing, written as a ChangeSet against the room's text at `version`, as the page of `engine` sends it: as it is for engine A; for
 *  engine B an edit made on every edit the room had at `version`. Anything else a test sends goes through as it is. */
export function asSent(engine: RoomEngine | undefined, client: string, version: number, updates: readonly unknown[]): unknown[] {
  if (!engine?.follows) return [...updates];
  const held = (engine.since(0) ?? []).map((u) => u.wire as LiveEdit);
  let n = held.filter((e) => e.id.startsWith(`${client}:`)).length;
  let made = held.slice(0, version);
  return updates.map((update) => {
    const change = changeIn(update);
    if (!change) return update;
    const heads = made.map((e) => e.id).filter((id) => !made.some((e) => e.parents.includes(id)));
    const before = change.length === engine.doc.length ? engine.doc : Text.of(["\0".repeat(change.length)]);
    const edit = liveEditOf(client, ++n, heads, change, before);
    made = [...made, edit];
    return { changes: edit };
  });
}

function changeIn(update: unknown): ChangeSet | null {
  try { return ChangeSet.fromJSON((update as { changes: unknown }).changes); } catch { return null; }
}
