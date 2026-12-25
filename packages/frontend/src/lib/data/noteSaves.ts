// The saves of each note that were handed to the writer and have not been answered: the ONE place that knows them
// (draftActions.ts). More than one can be unanswered (a page-exit save does not wait for the one before it), and they
// can be answered out of order (the app refuses a title that is too long at once, while the save before it is still on
// the wire). A note is idle only when every one of them is answered.
//
//   void saves.track(id, () => send(), { markdown, title });   // a save of the editor: what it carries
//   void saves.track(id, () => writing);                        // another write of the note's text
//   await saves.settled(id);                                    // every save handed over so far is answered
//   saves.base(id)                                              // the text the next save builds on, if any is on its way

type SentText = { markdown: string; title: string };
type Save = { done: Promise<boolean>; sent?: SentText; answered?: boolean; failed?: boolean };

export function createNoteSaves(onIdle: (nodeId: string) => void) {
  const notes = new Map<string, Save[]>();
  const unanswered = (nodeId: string) => (notes.get(nodeId) ?? []).filter((save) => !save.answered);

  /** Resolves once every save of the note handed over so far is answered, with the outcome of the newest still
   *  unanswered one (false: refused, or it could not be stored); undefined when none is. */
  function settled(nodeId: string): Promise<boolean> | undefined {
    const waiting = unanswered(nodeId).map((save) => save.done);
    const newest = waiting.pop();
    return newest && (waiting.length ? Promise.allSettled(waiting).then(() => newest) : newest);
  }

  return {
    /** Register the save `run` makes, before it runs; `sent` for a save of the editor's draft. */
    track(nodeId: string, run: () => Promise<boolean>, sent?: SentText): Promise<boolean> {
      const list = notes.get(nodeId) ?? [];
      const save: Save = { done: Promise.resolve(true), sent };
      list.push(save);
      notes.set(nodeId, list);
      save.done = run();
      const answered = (ok: boolean) => {
        save.answered = true;
        save.failed = !ok;
        if (notes.get(nodeId) !== list || list.some((each) => !each.answered)) return;
        notes.delete(nodeId);
        onIdle(nodeId);
      };
      void save.done.then(answered, () => answered(false));
      return save.done;
    },
    settled,
    /** `settled` of every note that has a save unanswered. */
    all(): [string, Promise<boolean>][] {
      return [...notes.keys()].map((nodeId) => [nodeId, settled(nodeId)!]);
    },
    busy(nodeId: string): boolean { return notes.has(nodeId); },
    /** How many saves of the editor's draft are unanswered. */
    editorSaves(nodeId: string): number { return unanswered(nodeId).filter((save) => save.sent).length; },
    /** What the newest editor save carries, however it ends: the text the person last handed over. Undefined when idle. */
    typed(nodeId: string): SentText | undefined {
      return notes.get(nodeId)?.findLast((save) => save.sent)?.sent;
    },
    /** What the newest editor save not known to have failed carries: the server holds it before the next save arrives
     *  (the note's write lane sends in order). Undefined when idle, or when every save on its way failed. */
    base(nodeId: string): SentText | undefined {
      return notes.get(nodeId)?.findLast((save) => save.sent && !save.failed)?.sent;
    },
    clear(): void { notes.clear(); },
  };
}
