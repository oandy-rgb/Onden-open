// The editor's side of live editing (experiment), mounted beside the markdown editor while a note is open for editing on a server
// that has it on. It joins the note's room, shows who else is here, and when the room cannot go on says so once in plain words and
// leaves the note to ordinary saving. All the work is in session.ts; this file only connects it to React, the editor and the draft.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { addToast, useOnline } from "../../lib/appStore";
import { drafts, isBrowserOnline, loadCollabChannel } from "../../lib/data";
import { onPageHide } from "../../lib/pageHide";
import { useT } from "../../lib/i18n";
import type { NoteEditorHandle } from "../types";
import { Compartment, StateEffect, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { CollabSession, type CollabTransport, type EndReason } from "./session";
import "./i18n";
import "./collab.css";

type Props = { noteId: string | undefined; editorRef: RefObject<NoteEditorHandle | null> };

/** The notice for how a session ended (null: the person moved on, nothing to say). Each is a plain sentence, never a code. */
function endedNotice(reason: EndReason, t: (key: string) => string): string | null {
  switch (reason) {
    case "left": return null;
    case "connection": return t("Lost the connection to the shared note. What you typed is kept on this device and is saved when the connection is back.");
    case "removed": case "refused": return t("You can no longer edit this note, so live editing ended.");
    case "save_refused": return t("The shared note could not be saved, so live editing ended. What you typed is kept.");
    case "gone": return t("This note was moved to the trash, so live editing ended.");
    default: return t("Live editing ended. This note is saved the usual way again, and what you typed is kept.");
  }
}

/** One note's visit: what the bridge knows between effects. */
type Visit = { session: CollabSession | null; starting: boolean; leaving: boolean; /** The room ended on its own: not started again for this note until it is opened again. */ gaveUp: boolean;
  /** Typed words were still to be sent: joins once they are. */ waiting: boolean };

export default function CollabBridge({ noteId, editorRef }: Props) {
  const t = useT();
  const online = useOnline();
  const saveStatus = drafts.useSnapshot(noteId)?.status;
  const [others, setOthers] = useState<{ name: string; slot: number }[]>([]);
  const visit = useRef<Visit | null>(null);

  const begin = useCallback(async (id: string, v: Visit) => {
    v.starting = true;
    // The room's extension lives in a compartment of this module's own, added to the editor the first time (the editor knows
    // nothing of it but whether a room holds its text).
    const slot = new Compartment();
    let installedIn: EditorView | null = null;
    const host = {
      view: () => editorRef.current?.roomView() ?? null,
      attach: (extension: Extension | null) => {
        const view = editorRef.current?.roomView(extension !== null);
        if (!view) return;
        view.dispatch({ effects: installedIn === view ? slot.reconfigure(extension ?? []) : StateEffect.appendConfig.of(slot.of(extension ?? [])) });
        installedIn = view;
      },
    };
    try {
      const { collabChannel, collabFailure, holdNoteForRoom, resumeLeftRooms } = await loadCollabChannel();
      // What an earlier page, or this note's last room, had not brought to the server goes first.
      await resumeLeftRooms(id);
      const transport: CollabTransport = { ...collabChannel, failure: collabFailure };
      // A person who typed while joining has text the room was not built from: start over, a few times, then stay in ordinary editing.
      for (let attempt = 0; attempt < 3 && !v.leaving; attempt++) {
        // (before the record is open it says nothing of the words an earlier page left)
        await drafts.typingOpened(id);
        // What is waiting to be saved goes first: the room starts from the note as the server holds it.
        if (!(await drafts.flush())) { v.waiting = drafts.unsentTyping(id); return; }
        if (v.leaving) return;
        // words the server has not taken go first: the room's text would replace them on the screen
        v.waiting = drafts.unsentTyping(id);
        if (v.waiting) return;
        const session = new CollabSession({
          noteId: id, host, transport,
          hold: holdNoteForRoom,
          onOthers: (list) => { if (!v.leaving) setOthers(list); },
          onEnd: (reason) => {
            v.session = null;
            if (reason !== "left") v.gaveUp = true;
            const notice = endedNotice(reason, t);
            if (notice && !v.leaving) addToast(notice, "info");
          },
        });
        v.session = session;
        const result = await session.start();
        if (result === "joined") return;
        v.session = null;
        // (words may have become unsent while joining, which is then why it did not go in: asked for again once they are sent)
        v.waiting = drafts.unsentTyping(id);
        if (v.waiting || result !== "raced") return;
      }
    } finally {
      v.starting = false;
    }
  }, [editorRef, t]);

  // One visit per note. Going offline does not end it (the session mends a short break itself, and ends itself after a long one);
  // being offline only keeps it from starting.
  useEffect(() => {
    if (!noteId) return;
    const v: Visit = { session: null, starting: false, leaving: false, gaveUp: false, waiting: false };
    visit.current = v;
    if (isBrowserOnline()) void begin(noteId, v);
    // (offline too: the text a lost room left on this device is shown, not only sent)
    else void loadCollabChannel().then((c) => c.resumeLeftRooms()).catch(() => {});
    // The page going to the background sends what is typed; it does not leave the room (the person may come straight back).
    const stopHide = onPageHide(() => v.session?.flushNow());
    return () => {
      v.leaving = true;
      stopHide();
      v.session?.stop();
      v.session = null;
      visit.current = null;
      setOthers([]);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a visit is per note; `begin` and the connection are read when it starts
  }, [noteId]);

  // The connection comes back after the note was opened offline: join then.
  useEffect(() => {
    const v = visit.current;
    if (online && noteId && v && !v.session && !v.starting && !v.leaving && !v.gaveUp) void begin(noteId, v);
  }, [online, noteId, begin]);

  // The words that kept this page out of the room have been sent.
  useEffect(() => {
    const v = visit.current;
    if (saveStatus === "saved" && noteId && v?.waiting && !v.starting && !v.leaving) void begin(noteId, v);
  }, [saveStatus, noteId, begin]);

  if (others.length === 0) return null;
  // The strip names at most three people; the rest are counted.
  const named = others.filter((_, i) => i < 3);
  const names = named.map((o) => o.name).join(t(", "));
  const text = others.length > 3
    ? t("Editing together: {names} and {count} more", { names, count: others.length - 3 })
    : t("Editing together: {names}", { names });
  return (
    <div className="collab-strip" role="status">
      <span className="collab-strip__dots" aria-hidden="true">
        {named.map((o) => <span key={o.name} className={`collab-strip__dot cm-collab-slot-${o.slot % 6}`} />)}
      </span>
      <span className="collab-strip__text">{text}</span>
    </div>
  );
}
