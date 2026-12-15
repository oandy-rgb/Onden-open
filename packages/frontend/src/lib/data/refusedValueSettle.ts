// Loaded on the first accepted attribute save whose answer carries a string value (writeRecovery.settleAcceptedSave),
// whether or not recovery holds a refused copy: not in the boot JS.
import { getRecoveryWrites, removeRecoveryWrite } from "./writeRecovery";
import { parseFields } from "./patchedBody";

/** The server now holds `value` at `path` (a PUT it accepted): a refused save of exactly that value is resolved, not
 *  lost, so it leaves recovery. Throws when storage refuses a removal (the entries from there on stay). */
export async function dropRefusedCopies(path: string, value: string): Promise<void> {
  for (const entry of getRecoveryWrites()) {
    if (entry.rejection !== undefined && entry.method === "PUT" && entry.path === path && parseFields(entry.body)?.value === value) {
      await removeRecoveryWrite(entry.id);
    }
  }
}
