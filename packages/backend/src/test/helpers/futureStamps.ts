import { seedQ } from "./seedQ.js";

/** Brings a shared workspace's clock, and the stamps written while it was ahead, back to the machine's time. For a file that
 *  sets the clock ahead: the files after it on the same database would date their edits from that clock
 *  (attributeConflictRevert), or read its stamps as a device whose clock ran ahead (peerClockWait). */
export async function leaveNoFutureStamps(workspaceId: string): Promise<void> {
  const now = Date.now();
  await seedQ(`UPDATE sync_clock SET hlc_wall = $1, hlc_counter = 0 WHERE workspace_id = $2 AND hlc_wall > $1`, [now, workspaceId]);
  for (const table of ["sync_stamps", "sync_stamp_heads"]) {
    await seedQ(`UPDATE ${table} SET hlc_wall = $1 WHERE workspace_id = $2 AND hlc_wall > $1`, [now, workspaceId]);
  }
}
