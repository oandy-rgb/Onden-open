// What is typed between asking for a note and that note being there to type into. Making a note takes a moment (the
// writer's answer, then the editor showing it): left alone, those keys went into the note still on screen, or nowhere.
// Where they belong is the caller's: the title of a note made empty (「新增文字筆記」), the end of the body of one made
// with a title or a body already (the palette's 「建立筆記：…」, a template).
//
// Each creation has its own hold, an unseen field. A hold is never dropped with words in it. It has one ending
// (`end`) with three places for them: the new note's title field or body editor (a `WordsPlace`), that note through
// the writer (no place is coming), or, when no note was made, recovery. It has no time limit while the creation is still running: the write
// has its own deadline and answers one way or the other.
//
// After a refusal the keys keep going into that same recovery copy, until the person presses somewhere (or Tab,
// another new note): there is no new note for them, and the note on screen is not where they were meant.
// Leaving the page keeps a recovery copy too; it is removed if the note gets the words after all.
import { t } from "./i18n";
import { isImeComposing } from "./keys";
import { registerModuleState } from "./moduleState";
import { onPageHide } from "./pageHide";

type HoldEnds = {
  /** The note exists and no place on screen will take the words: save them into it. */
  save(noteId: string, words: string): void;
  /** Keep the words where the person can find them: no note was made ("refused"), or the page is being left before
   *  they reached it ("left"). Returns how to remove that copy (it was replaced, or the words arrived). */
  keep(words: string, why: "refused" | "left"): () => void;
};

type TypingHold = {
  /** The note was made. True when its place on screen is expected to take the words (false: a newer creation has the
   *  screen). */
  created(noteId: string): boolean;
  notCreated(): void;
};

/** Where on screen the held words go. */
export type WordsPlace = {
  /** It is on the page and shows the note `noteId` now. */
  shows(noteId: string): boolean;
  /** Take focus; false when it cannot yet (behind a sheet or dialog). */
  focus(): boolean;
  /** Put the words in, as typed, with the caret after them. */
  put(words: string): void;
};
type Destination = { place: WordsPlace } | "save" | "keep";

/** While a refused creation's keys are still collected, its recovery copy is brought up to date this long after one. */
const KEEP_AFTER_MS = 500;
/** How long a made note's place may stay away (or unable to take focus) with no dialog in the way. */
const PLACE_WAIT_MS = 10_000;
const STEP_MS = 50;

type Hold = TypingHold & {
  noteId: string | null;
  take(place: WordsPlace, done: (typed: boolean) => void): () => void;
  /** A newer creation began: the screen and the keys are its now. */
  supersede(): void;
  /** End now, without a place on screen. */
  finish(): void;
};

/** Live holds, oldest first. */
const holds: Hold[] = [];
registerModuleState({ name: "typingHold.holds", scope: "ui", clear: () => { for (const hold of [...holds]) hold.finish(); } });

/** Held words as one line, for a title. */
export const lineOf = (text: string) => text.replace(/[\r\n]+/g, " ");

/** Call inside the press that makes a note. */
export function holdTyping(ends: HoldEnds): TypingHold {
  for (const earlier of [...holds]) earlier.supersede();
  const box = document.createElement("textarea");
  box.setAttribute("aria-label", t("Title"));
  box.setAttribute("data-typing-hold", "");
  box.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;padding:0;border:0;font-size:16px";
  let superseded = false;
  let composing = false;
  let chose = false; // the person pressed somewhere: focus is theirs from then on
  let handing = false; // the words' place is taking focus: not to be taken back
  let waited = 0;
  let timer: number | undefined;
  let refused = false; // no note was made: the keys are collected for recovery
  let keepTimer: number | undefined;
  /** The recovery copy that holds some of the words now. */
  let kept: { words: string; drop(): void } | null = null;

  const live = () => holds.includes(hold);
  const takeKeys = () => {
    if (chose || superseded || !live()) return;
    if (!box.isConnected) document.body.appendChild(box);
    if (document.activeElement !== box) box.focus({ preventScroll: true });
  };
  const elsewhere = (e: Event) => {
    if (handing || e.target === box) return;
    // Typing in a dialog opened on top is meant for that dialog.
    const dialog = e.target instanceof Element ? e.target.closest("dialog[open]") : null;
    if (dialog && !dialog.contains(box)) return;
    takeKeys();
  };
  const pressed = () => { chose = true; if (refused) end("keep"); };
  /** Bring the recovery copy up to what is typed. The new copy is stored before the older one goes. */
  const keepCopy = () => {
    window.clearTimeout(keepTimer);
    const words = lineOf(box.value);
    if (words === (kept?.words ?? "")) return;
    const older = kept;
    kept = words ? { words, drop: ends.keep(words, refused ? "refused" : "left") } : null;
    older?.drop();
  };
  // A closing dialog or menu hands focus back to where it opened from, and may take the field out of the page with it.
  const removed = new MutationObserver(() => { if (!box.isConnected) takeKeys(); });

  const detach = () => {
    window.clearTimeout(timer);
    window.clearTimeout(keepTimer);
    stopLeaveWatch();
    removed.disconnect();
    window.removeEventListener("focusin", elsewhere, true);
    window.removeEventListener("pointerdown", pressed, true);
    holds.splice(holds.indexOf(hold), 1);
  };

  /** The one ending: every hold goes through it, and its words go to `to`. */
  const end = (to: Destination) => {
    if (!live()) return;
    if (to === "keep") { refused = true; keepCopy(); }
    const words = box.value;
    detach();
    box.remove();
    if (to === "keep") return;
    if (words && typeof to === "object") to.place.put(words);
    else if (words) ends.save(hold.noteId!, words);
    kept?.drop(); // the words are in the note: the copy made on the way out is no longer needed
  };

  /** A made note whose place has not come: after long enough (dialogs not counted), save the words directly. */
  const awaitPlace = () => {
    timer = window.setTimeout(() => {
      if (!document.querySelector("dialog[open]")) waited += STEP_MS;
      if (waited >= PLACE_WAIT_MS) end("save"); else awaitPlace();
    }, STEP_MS);
  };

  const hold: Hold = {
    noteId: null,
    created(noteId) {
      hold.noteId = noteId;
      if (superseded) { end("save"); return false; }
      awaitPlace();
      return true;
    },
    notCreated() {
      if (hold.noteId !== null) return;
      if (superseded || chose) { end("keep"); return; }
      refused = true;
      keepCopy();
    },
    supersede() {
      superseded = true;
      if (hold.noteId !== null) end("save");
      else if (refused) end("keep");
    },
    take(place, done) {
      window.clearTimeout(timer);
      // Never inside the caller's effect: an input event raised during React's commit is undone by the field's own value.
      queueMicrotask(function hand() {
        if (!live()) return;
        // Moving focus mid-composition would cut the word being composed.
        if (composing) { box.addEventListener("compositionend", () => queueMicrotask(hand), { once: true }); return; }
        // The editor uses one title field and one body editor for whichever note it shows: the words go in only while
        // it shows theirs.
        if (!place.shows(hold.noteId!)) { end("save"); done(false); return; }
        handing = true;
        const focused = place.focus();
        handing = false;
        // Behind a sheet or dialog it cannot take focus: keep holding until it can.
        if (!focused) {
          if (!document.querySelector("dialog[open]")) waited += STEP_MS;
          if (waited >= PLACE_WAIT_MS) { end("save"); done(false); return; }
          takeKeys();
          timer = window.setTimeout(hand, STEP_MS);
          return;
        }
        const typed = box.value !== "";
        end({ place });
        done(typed);
      });
      return () => end("save");
    },
    finish() { end(hold.noteId === null ? "keep" : "save"); },
  };

  // Focus dropped to the page itself (nothing else took it, so no focusin): take it back just after.
  box.addEventListener("blur", () => window.setTimeout(takeKeys));
  box.addEventListener("compositionstart", () => { composing = true; });
  box.addEventListener("compositionend", () => { composing = false; });
  box.addEventListener("input", () => {
    if (!refused) return;
    window.clearTimeout(keepTimer);
    keepTimer = window.setTimeout(keepCopy, KEEP_AFTER_MS);
  });
  box.addEventListener("keydown", (e) => { if (refused && e.key === "Tab" && !isImeComposing(e)) end("keep"); });
  const stopLeaveWatch = onPageHide(keepCopy);
  holds.push(hold);
  // Inside an open modal first: the page behind it cannot take focus.
  const modal = document.activeElement?.closest("dialog") ?? [...document.querySelectorAll("dialog[open]")].pop();
  (modal ?? document.body).appendChild(box);
  takeKeys();
  removed.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("focusin", elsewhere, true);
  window.addEventListener("pointerdown", pressed, true);
  return hold;
}

/** The hold of the note `noteId`, for its place on screen to take. `take` returns how to stop waiting for that place. */
export function holdFor(noteId: string): Pick<Hold, "take"> | null {
  return holds.find((hold) => hold.noteId === noteId) ?? null;
}

/** What to add after `body`'s last character so `words` start a paragraph of their own. Unlike `appendBlock` (editorLateEdits.ts),
 *  nothing already there is trimmed: a template ends on an empty `- [ ] ` that must stay a box. */
export function afterText(body: string, words: string): string {
  const gap = !body.trim() || body.endsWith("\n\n") ? "" : body.endsWith("\n") ? "\n" : "\n\n";
  return gap + words;
}
