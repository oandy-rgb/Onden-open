// "Stop keeping a copy here" (the browser version; backend services/peerLetGo.ts): the backend says whether the server has everything and takes this device off
// the list, and this file answers for what only the page holds, which the backend cannot see.
//
//   if (await letGo.heldHere() > 0) …          // words typed, waiting or refused on this page: nothing may be erased
//   const seen = await letGo.check()           // {state: "ready"}, {state: "left", left} or {state: "refused", code}
//   const done = await letGo.remove(password)  // {state: "removed"}: only then may the copy be erased
import type { LetGoState } from "@onden/markdown/contract";
import { prepareEditorForExit } from "./draftActions";
import { keptCopies } from "./pageLeave";
import { post } from "./peerPairing";
import { leftRecords } from "./roomLeave";
import { recovery } from "./sync";
import { unsentTypingNotes } from "./typingRecord";
import { hasPendingWrite } from "./writeQueue";

export const letGo = {
  /** How many things only this browser holds: unsaved or refused text, and writes not yet taken, including what a closed or other tab left
   *  (a lost live-editing room's record, a save kept on the way out). The editor's own save is finished first. */
  heldHere: async (): Promise<number> => {
    const saved = await prepareEditorForExit();
    await recovery.refresh();
    const waiting = await hasPendingWrite(() => true);
    const kept = recovery.list().length + (await unsentTypingNotes()).length + leftRecords.entries().length + keptCopies().length;
    return kept + (saved ? 0 : 1) + (waiting ? 1 : 0);
  },
  check: (): Promise<LetGoState> => post("/api/peer/hub/let-go", {}),
  /** `password`: the owner's password of the server, forwarded once and kept nowhere. */
  remove: (password: string): Promise<LetGoState> => post("/api/peer/hub/let-go", { password }),
};
