// The undo and restore arguments whose absence would silently bring back less, delete more than was confirmed, or lose a record, are required:
// leaving one out is a compile error. Each `@ts-expect-error` below is that error; if one of them compiles again, `tsc --noEmit` fails with
// "unused '@ts-expect-error' directive". Nothing here runs.
import { it } from "vitest";
import type { createRestoreRelay } from "../browser/restoreKept.js";
import type { importExtras, importFunctionRefs } from "../services/backupExtras.js";
import type { applyRestore, previewBackupRestore } from "../services/backupRestore.js";
import type { startRestoreJob } from "../services/backupRestoreJobs.js";
import type { restoreSystemAttrs } from "../services/backupSystemAttrs.js";
import type { restoreEvent } from "../services/eventRestore/index.js";
import type { noteStatesAt } from "../services/history/pointInTime.js";
import type { readableNotesSql } from "../services/history/readableNotes.js";
import type { purgeDeleted, restoreLive, restorePlan } from "../services/nodeTrash.js";
import type { backedUpView, restoreNoteViews } from "../services/noteViews.js";
import type { ActorCtx } from "../types.js";

type Doors = {
  restoreEvent: typeof restoreEvent; restorePlan: typeof restorePlan; restoreLive: typeof restoreLive; purgeDeleted: typeof purgeDeleted;
  noteStatesAt: typeof noteStatesAt; readableNotesSql: typeof readableNotesSql; previewBackupRestore: typeof previewBackupRestore; applyRestore: typeof applyRestore;
  startRestoreJob: typeof startRestoreJob; importExtras: typeof importExtras; importFunctionRefs: typeof importFunctionRefs; restoreSystemAttrs: typeof restoreSystemAttrs;
  restoreNoteViews: typeof restoreNoteViews; backedUpView: typeof backedUpView; createRestoreRelay: typeof createRestoreRelay;
};

export async function neverCalled(a: ActorCtx, ws: string, any: never, doors: Doors): Promise<void> {
  const { restoreEvent, restorePlan, restoreLive, purgeDeleted, noteStatesAt, readableNotesSql, previewBackupRestore, applyRestore, startRestoreJob, importExtras, importFunctionRefs, restoreSystemAttrs, restoreNoteViews, backedUpView, createRestoreRelay } = doors;
  // @ts-expect-error cascade: what the change set off would stay, and the undo would say it worked
  await restoreEvent("1", { actor: a, workspaceId: ws });
  // @ts-expect-error ownDelete: notes under it in the trash would be left out of what comes back
  await restorePlan(ws, ws, {});
  // @ts-expect-error ownDelete
  await restoreLive(a, ws, ws, { causeEventId: "1", uiContext: "x" });
  // @ts-expect-error expected: notes deleted since the confirmation would go for good with the rest
  await purgeDeleted(a, ws, ws, {});
  // @ts-expect-error both words: a rewind would not see the notes it has to delete again
  await noteStatesAt(a, ws, any, {}, undefined, {});
  // @ts-expect-error includeTrashed: the notes in the trash would drop out of a rewind's undo
  await readableNotesSql(a, ws, "n", [], {});
  // @ts-expect-error parentNote: the preview would show another place than the person chose
  await previewBackupRestore(a, ws, any, "merge", ws);
  // @ts-expect-error parentNote: the notes would not be put under the chosen note
  await applyRestore(a, ws, any, "merge", ws, ws, undefined);
  // @ts-expect-error parentNote
  await startRestoreJob(a, ws, ws, ws, "merge");
  // @ts-expect-error rssIds: saved notes would name other subscriptions than the ones written
  await importExtras(ws, a, any, any, any, true);
  // @ts-expect-error anchorRemap: a paragraph card's review progress would be looked for under the id it had in the backup
  await importExtras(ws, a, any, any, any, true, any);
  // @ts-expect-error only: functions would be added to holders this restore did not make
  await importFunctionRefs(ws, a, [], any, any);
  // @ts-expect-error rssIds: a moved note would lose the feed it came from
  await restoreSystemAttrs(a, ws, ws, [], { withPerson: true, published: any }, any);
  // @ts-expect-error ids: a view would keep filtering on ids that are not there after the restore
  await restoreNoteViews(ws, ws, []);
  // @ts-expect-error ids
  backedUpView({});
  // @ts-expect-error startHeld: the restore's job would never start and the page would wait for it
  createRestoreRelay({ saveLoop: any, temporary: any });
}

it("is checked by the compiler, not run", () => {});
