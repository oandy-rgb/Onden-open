// A live-editing room keeps the open note's body (modules/collab, experiment): the hand-over between the room and the draft.
// Loaded with live editing (lib/data index loadDraftRoomHold), never at boot; the draft's own side (no autosave of a held body,
// no adopting a synced row, waiting at sign-out and reload) stays in draftActions.ts, which owns the state through `roomSeam`.

import { getAppState, getNode, setAppState, type SaveStatus } from "../appStore";
import { nodeNeedsBody } from "../api";
import { readOverviewDraft, roomSeam, saveNoteBody, typeIntoDraft } from "./draftActions";

/** Whether the editor shows this note now. */
const shows = (nodeId: string) => readOverviewDraft(nodeId) !== null;
import { registerModuleState } from "../moduleState";

type RoomHeld = { nodeId: string; text: string; leaving?: string; edit?: (text: string) => boolean; status: "saved" | "saving" | "unsaved"; settle?: () => Promise<boolean> };
const holds = new Map<string, RoomHeld>();

roomSeam.install({
  type(nodeId, markdown) {
    const held = holds.get(nodeId);
    if (!held) return false;
    held.text = markdown;
    if (held.leaving !== undefined) held.status = "unsaved";
    setAppState({ overviewDraft: markdown });
    if (held.leaving !== undefined) roomSeam.refresh(nodeId);
    return true;
  },
  get: nodeId => holds.get(nodeId),
  has: (nodeId) => holds.has(nodeId),
  async settle(nodeId) {
    const targets = [...holds.values()].filter(held => nodeId === undefined || held.nodeId === nodeId);
    const results = await Promise.all(targets.map(async held => {
      const before = held.text;
      const saved = held.settle ? await held.settle() : held.status === "saved";
      return { held, ok: saved && before === held.text };
    }));
    return results.filter((r) => !r.ok || (r.held.leaving !== undefined && r.held.leaving !== r.held.text)).map((r) => ({ nodeId: r.held.nodeId, text: r.held.text }));
  },
});

export type RoomHold = {
  /** What the room says about storing the text: "unsaved" (not even in the room yet), "saving" (the room has it, the note does not),
   *  "saved" (the note holds it). Never "saved" from anything but the server's word. */
  status(status: Extract<SaveStatus, "unsaved" | "saving" | "saved">): void;
  /** Freeze the text covered by this session before a reopened editor can type. */
  handoff(): void;
  /** Route an edit from outside the editor through the same update stream as typing. */
  onEdit(edit: (text: string) => boolean): void;
  /** Waits until the room has stored this editor's text (or gives up): a sign-out or reload may not leave before. */
  onSettle(settle: () => Promise<boolean>): void;
  /** The room is over for this note. `stored`: the room has stored the departing editor’s text. Otherwise the
   *  text goes back to ordinary saving, merged onto `base`: the text before its first unpersisted edit.
   *  Without one the row the store holds is used, which the sync may have moved past what this editor has. */
  release(how: { stored: boolean; base?: string }): void;
};

/** Hand the note's body to a room. Null when the editor does not show the note or a room already holds it. */
export function holdNoteForRoom(nodeId: string): RoomHold | null {
  if (!shows(nodeId) || holds.has(nodeId)) return null;
  const mine: RoomHeld = { nodeId, status: "saved", text: getAppState().overviewDraft };
  holds.set(nodeId, mine);
  return {
    handoff() { mine.leaving = mine.text; mine.edit = undefined; },
    onEdit(edit) { mine.edit = edit; },
    status(status) {
      if (holds.get(nodeId) !== mine) return;
      mine.status = status;
      roomSeam.refresh(nodeId);
    },
    onSettle(settle) { if (holds.get(nodeId) === mine) mine.settle = settle; },
    release({ stored, base: known }) {
      if (holds.get(nodeId) !== mine) return;
      holds.delete(nodeId);
      const row = getNode(nodeId);
      const storedBody = row && !nodeNeedsBody(row) ? row.markdown ?? "" : null;
      // Only the text frozen on departure belongs to this acknowledgement. A reopened draft may already be newer.
      const base = stored ? mine.leaving ?? mine.text : known ?? storedBody;
      if (base === null) return;
      if (!shows(nodeId)) {
        // The editor moved on first: the text the room left is this note's own save, from that base.
        if (mine.text !== base) void saveNoteBody(nodeId, mine.text, base).catch(() => {});
        return;
      }
      roomSeam.bases.set(nodeId, { markdown: base, title: roomSeam.bases.get(nodeId)?.title ?? row?.title ?? "" });
      // The room no longer holds it: the text goes back to ordinary saving like a keystroke.
      if (getAppState().overviewDraft !== base) typeIntoDraft(nodeId, { markdown: getAppState().overviewDraft });
      else roomSeam.refresh(nodeId);
    },
  };
}

// The holds live as long as the page (a room ends them); a test starts with none.
registerModuleState({ name: "draftRoomHold", scope: "page", clear: () => holds.clear() });
