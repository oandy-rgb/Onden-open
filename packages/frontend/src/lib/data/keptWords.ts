// Words that will not go into a note by themselves: put in the recovery panel and said, in one call, so that neither can be
// done without the other. The one way for the typing record (typingSender.ts) and a left room's list (draftRoomHold.ts).
//
//   await keepWordsAndTell([{ method, path, body, idemKey }], { reason, shared });

import { addToast } from "../appStore";
import { registerDictionary, t } from "../i18n";
import { ROOM_LEFT_ZH_TW } from "./strings.zh-TW";
import { preserveDirectRejection } from "./writeRecovery";

// (a record out of a room may be sent by a page that never loaded live editing)
registerDictionary("zh-TW", ROOM_LEFT_ZH_TW);

/** Resolves once every request is kept, and then tells the person once. `shared`: the words were typed into a shared note. */
export async function keepWordsAndTell(requests: Parameters<typeof preserveDirectRejection>[0][], { reason, shared, refusal }: { reason: string; shared?: boolean | undefined; refusal?: unknown }): Promise<void> {
  for (const request of requests) await preserveDirectRejection(request, reason, refusal);
  if (!requests.length) return;
  addToast(shared
    ? t("Some of what you typed could not be matched with the shared note. Nothing was overwritten: your version is kept here for you to copy.")
    : t("Some of what you typed could not be saved into the note. Nothing was overwritten: your version is kept here for you to copy."), "info");
}
