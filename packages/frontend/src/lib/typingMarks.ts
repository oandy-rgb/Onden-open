// Which queued rows hold text still being typed (lib/data/keptWrites.ts `typing`): each is marked by a Web Lock named by
// its key while its page lives. Reads show the server's text for such a row, as before there was one: a note opened in a
// second tab on top of unsent text, and edited there, was merged with that text into the server twice. The mark goes when
// the row becomes the note's save, or with the page; the row then shows like any queued text. Outside lib/data: the
// local-DB worker reads it too.
import { registerModuleState } from "./moduleState";
import { heldLockNames, holdLockUntilReleased } from "./webLock";

const TYPING_LOCK = "onden-typing:";
const marks = new Set<() => void>();
/** Set by endTypingMarks: this page sends and marks nothing more. */
let ended = false;

/** Mark `idemKey`'s row as being typed, until the returned call or the page's end. */
export function markTyping(idemKey: string): () => void {
  if (ended) return () => {};
  const calledOff = new AbortController();
  const held = holdLockUntilReleased(TYPING_LOCK + idemKey, calledOff.signal);
  const end = () => {
    if (!marks.delete(end)) return;
    calledOff.abort();
    void held.then((release) => release());
  };
  marks.add(end);
  return end;
}

/** The page is frozen or going (lib/data/sendingHere.ts stopAllSendingHere): every mark goes. */
export function endTypingMarks(): void {
  ended = true;
  for (const end of [...marks]) end();
}

/** `writes` without the rows some live page is still typing (this one too: its editor holds newer text). For what is
 *  shown and stored as a note's text; the queue's drain has its own lock (lib/data/sendingHere.ts). */
export async function withoutTypedRows<W extends { idem_key: string | null }>(writes: W[]): Promise<W[]> {
  if (!writes.length) return writes;
  const typing = await heldLockNames(TYPING_LOCK);
  return typing.size ? writes.filter((write) => !typing.has(TYPING_LOCK + write.idem_key)) : writes;
}

registerModuleState({ name: "typingMarks", scope: "page", clear: () => { endTypingMarks(); ended = false; } });
