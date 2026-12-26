// The sync arguments whose absence would silently send or keep less, or skip a check, are required: leaving one out is a compile error. Each
// `@ts-expect-error` below is that error; if one of them compiles again, `tsc --noEmit` fails with "unused '@ts-expect-error' directive". Nothing here runs.
import { it } from "vitest";
import type { ActorCtx } from "../types.js";
import type { Centre, HubRecord, HubTransport, thisDevice } from "../services/peerExchange.js";
import type { readChangeBundle, readHistoryChunks } from "../services/stampedBundle.js";
import type { readStampedPages } from "../services/stampedSnapshot.js";
import type { membershipDigest, membershipPage, nodesFor } from "../services/sync/membership.js";
import type { readBundleHistory, seenParentsOf } from "../spine/historyLayer.js";
import type { readBundlePages } from "../spine/stampedBundle.js";
import type { setAsideRescue } from "../spine/stampedMerge/dbDismiss.js";
import type { trashOrphanedChildren } from "../spine/stampedMerge/rules/trash.js";
import type { putInboxPage } from "../spine/stampedInbox.js";
import type { stampTransaction } from "../spine/stamps.js";

type Doors = {
  readChangeBundle: typeof readChangeBundle; readHistoryChunks: typeof readHistoryChunks; readStampedPages: typeof readStampedPages; readBundlePages: typeof readBundlePages;
  membershipDigest: typeof membershipDigest; membershipPage: typeof membershipPage; nodesFor: typeof nodesFor; readBundleHistory: typeof readBundleHistory;
  seenParentsOf: typeof seenParentsOf; setAsideRescue: typeof setAsideRescue; putInboxPage: typeof putInboxPage; trashOrphanedChildren: typeof trashOrphanedChildren;
  stampTransaction: typeof stampTransaction;
};
type DeviceSteps = ReturnType<typeof thisDevice>;
type DeviceRecords = Centre["records"];

export async function neverCalled(a: ActorCtx, ws: string, any: never, steps: DeviceSteps, doors: Doors): Promise<void> {
  const { readChangeBundle, readHistoryChunks, readStampedPages, readBundlePages: pagesOf, membershipDigest, membershipPage, nodesFor, readBundleHistory, seenParentsOf, setAsideRescue, putInboxPage, trashOrphanedChildren, stampTransaction } = doors;
  // @ts-expect-error realign: the older rows of a label asked for whole would not be sent
  await steps.read(any);
  // @ts-expect-error realign
  await readChangeBundle(a, ws, any, { to: null, before: null });
  // @ts-expect-error to: two devices would share one place in the records sent again
  await readChangeBundle(a, ws, any, { realign: [], before: null });
  // @ts-expect-error before: a removed device would still be answered
  await readChangeBundle(a, ws, any, { realign: [], to: null });
  // @ts-expect-error realign
  await pagesOf(ws, any, any, { to: null });
  // @ts-expect-error to
  await pagesOf(ws, any, any, { realign: [] });
  // @ts-expect-error before
  await readHistoryChunks(a, ws, [], {});
  // @ts-expect-error before
  await readStampedPages(a, ws, { since: null, layer: "rows" }, any);
  // @ts-expect-error both expectations: a page of a set that moved would be taken as current
  await membershipDigest(a, ws, {});
  // @ts-expect-error both expectations
  await membershipPage(a, ws, { cursor: "" });
  // @ts-expect-error both expectations
  await nodesFor(a, ws, [], {});
  // @ts-expect-error notesSent: the bases the receiver shows a merge from would not be sent
  await readBundleHistory(ws, any, any, any);
  // @ts-expect-error again: the records an earlier bundle may have lost would not be sent again
  await seenParentsOf([]);
  // @ts-expect-error only: every write of the rescue would be set aside, for good
  await setAsideRescue(a, ws, ws);
  // @ts-expect-error admit: a restarted node would take the bundle without asking about its sender again
  await putInboxPage(ws, any);
  // @ts-expect-error gone: a child of a note deleted for good would stay live under a deleted one
  trashOrphanedChildren([], any);
  // @ts-expect-error both words: a system job's write would be stamped as a person's and end what a person wrote
  await stampTransaction(ws, a.id);
  // @ts-expect-error notAPerson
  await stampTransaction(ws, a.id, { system: false });
  // @ts-expect-error noteDuty: the centre would go on running the jobs the device took
  const records: DeviceRecords = any as Omit<DeviceRecords, "noteDuty">;
  // @ts-expect-error node: a restored centre would be reported as having removed the device
  const hub: HubTransport = any as Omit<HubTransport, "node">;
  // @ts-expect-error duty
  const noDuty: HubRecord = any as Omit<HubRecord, "duty">;
  // @ts-expect-error centreExchange
  const noExchange: HubRecord = any as Omit<HubRecord, "centreExchange">;
  void [records, hub, noDuty, noExchange];
}

it("is checked by the compiler, not run", () => {});
