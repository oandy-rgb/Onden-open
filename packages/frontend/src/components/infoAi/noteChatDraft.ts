import { onSignOutElsewhere } from "../../lib/sessionStore";

/** A note's AI box: what is typed and not sent yet, and the question on its way. One per note for the page's life,
 *  outside the components that show it: closing the phone's 「資訊」 panel, switching its tab, or collapsing the AI panel
 *  unmounts the box, and the same note's two AI entries (the ✦ panel and the 「資訊」 panel's AI tab) read and write the
 *  same one, so a question still on its way can't be asked a second time.
 *  Only the composer reads the text, so a keystroke does not re-render every answer. */
type NoteChatDraft = {
  read(): string;
  write(next: string): void;
  sending(): boolean;
  setSending(next: boolean): void;
  /** The request id of the question being asked, kept until the server took it: asking the same again reuses it. */
  request: { key: string; id: string } | null;
  subscribe(notify: () => void): () => void;
};

const drafts = new Map<string, NoteChatDraft>();

export function noteChatDraft(nodeId: string): NoteChatDraft {
  let draft = drafts.get(nodeId);
  if (draft) return draft;
  let value = "";
  let sending = false;
  const listeners = new Set<() => void>();
  draft = {
    read: () => value,
    write(next) {
      value = next;
      for (const notify of listeners) notify();
    },
    sending: () => sending,
    setSending(next) {
      sending = next;
      for (const notify of listeners) notify();
    },
    request: null,
    subscribe(notify) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
  drafts.set(nodeId, draft);
  return draft;
}

/** Another tab signed out: this page's session ended without a reload, so the last account's typing goes. */
function forgetNoteChatDrafts(): void {
  for (const draft of drafts.values()) draft.write("");
  drafts.clear();
}
onSignOutElsewhere(forgetNoteChatDrafts);
