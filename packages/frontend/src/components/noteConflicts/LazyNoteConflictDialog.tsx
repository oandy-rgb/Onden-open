// The compare screen, loaded when it first opens.
import { Suspense } from "react";
import { lazyWithReload } from "../../lib/lazyWithReload";

const Dialog = lazyWithReload(() => import("./NoteConflictDialog"), { floats: true });

export function NoteConflictDialog({ noteId, onClose }: { noteId: string; onClose: () => void }) {
  return <Suspense fallback={null}><Dialog noteId={noteId} onClose={onClose} /></Suspense>;
}
