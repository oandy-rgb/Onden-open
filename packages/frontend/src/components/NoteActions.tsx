import { Suspense, useState, type ReactNode } from "react";
import { MoreHorizontal, PanelRight } from "lucide-react";
import type { NoteView } from "../lib/viewSwitch";
import { useT } from "../lib/i18n";
import type { NoteExportFormat, NoteExportOptions } from "../lib/noteExport";
import type { NoteActionView } from "../lib/data";
import { useIsMobile } from "../hooks/useIsMobile";
import { Pressable, usePopover } from "./ui";
import { lazyWithReload } from "../lib/lazyWithReload";
import { addToast } from "../lib/appStore";
import OptionalPartBoundary, { missingPartMessage } from "./OptionalPartBoundary";
import { loadNoteFunctionFiles } from "../modules";
import type { NoteFunctionItemsProps } from "./NoteFunctionItems";
import "./NoteActions.css";

// Per-note header actions (surface [per-note-actions-menu]). The imported
// modules' own header actions (FrontendModule.noteHeaderAction: skills' 交給 AI),
// the info panel's button on a phone only (a wide screen has it at the right
// of the top bar), and a "⋯" with the few things done to the note as a whole:
// its history, a copy, an export and Delete. PRESENTATIONAL — every handler is wired by OverviewEditorHost to
// the EXISTING machinery (domainWriters / nodeMutations / inline export).
//
// Which actions exist is decided by lib/data noteActionList (D112), the same
// list the context menu and the ⌘K palette render from; this menu shows the
// NOTE_HEADER_ACTIONS of it. Pin, colour, split, merge, sending a checklist
// and rename are in the sidebar's context menu and ⌘K. What the modules offer on
// the note (add a task, play it as slides, publish it…) is a group of its own.
//
// Two forms of one menu, drawn with the shared ui/Menu: a popover at the ⋯ on
// a wide screen; on a phone a bottom sheet — a row of big tiles (find,
// preview, history, export), a rounded block with 「複製一份」, then Delete.
// Adding a view changes how the page is shown, not the note: when offered it
// is its own 「新增檢視」 section above a 「這篇筆記」 one, in both forms, listing the
// kinds of view, each row marked ＋ — the heading and the mark say a tap adds
// a tab, not that it shows one already there. A kind that asks for a field first
// swaps the menu for that question, in the same place (sheet or popover).

export type ExportFormat = NoteExportFormat;

/** One way the open note can be shown, listed under ⋯ › 顯示… on a wide
 *  screen (OverviewEditor decides which exist for this note and runs them).
 *  `pressed` set: an on/off choice, shown checked. */
export type NoteDisplayRow = {
  id: string;
  /** i18n key. */
  label: string;
  pressed?: boolean;
  run: () => void;
};

export type NoteActionsProps = {
  /** The imported modules' header actions for this note, shown before ⋯
   *  (OverviewEditorHost renders FrontendModule.noteHeaderAction). */
  headerActions?: ReactNode;
  /** The info panel's entry on a phone: an icon button before ⋯ that opens the
   *  info sheet over the note. Absent on a wide screen, where the
   *  top bar holds the switch (AppTopbar). */
  inspectorToggle?: { pressed: boolean; onToggle: () => void };
  /** What this note offers, for this person (lib/data noteActionList): the
   *  menu shows the header ones of these. */
  actions: NoteActionView;
  /** The note's text and creation day, for the counts at the top of the menu. The text is
   *  read when the menu opens (it is not subscribed, so a keystroke does not redo the count). */
  stats?: { nodeId: string; body: () => string; createdAt?: string | null };

  /** The note, and where what the modules offer on it leads (NoteFunctionItems). */
  functions?: NoteFunctionItemsProps;

  /** The note and its space, for what a space offers on its notes (StartElsewhereMenuItem). */
  place?: { nodeId: string; spaceId: string };

  /** Open the note's compare/restore versions dialog. */
  onVersionHistory?: () => void;

  /** Phone only: the editor toolbar is folded away, so the sheet carries its
   *  find and view switch (OverviewEditor's quiet header). */
  phoneEditor?: {
    /** The current view; null when this note has no preview (PDF, handwriting). */
    view: NoteView | null;
    onSetView: (view: NoteView) => void;
    onFind?: () => void;
  };

  /** Wide screen only: the rows of ⋯ › 顯示…; none, no 顯示…. */
  displayRows?: readonly NoteDisplayRow[];

  onDuplicate: () => void;
  onPutBack?: () => void;
  onExport: (format: ExportFormat, options?: NoteExportOptions) => void | Promise<boolean>;
  onCopyMarkdown?: () => Promise<boolean>;
  exportBusy?: boolean;

  onDelete: () => void;
};

// What the open ⋯ holds (its rows, the export choices, the counts) loads on the first opening, with what
// the modules offer, so no row comes in under the finger. Without the latter the rest of the menu still opens.
const NoteActionsMenu = lazyWithReload(async () => (await Promise.all([import("./NoteActionsMenu"), loadNoteFunctionFiles().catch(() => null)]))[0], { floats: true });

export default function NoteActions(props: NoteActionsProps) {
  const t = useT();
  const phone = useIsMobile();
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);
  const actionMenu = usePopover({ open: menuOpen, onClose: closeMenu });

  return (
    <div className="note-actions">
      {props.headerActions}

      {props.inspectorToggle && (
        <Pressable
          type="button"
          className="note-actions-more-btn note-actions-info-btn notes-inspector-toggle tap-target"
          onClick={props.inspectorToggle.onToggle}
          aria-pressed={props.inspectorToggle.pressed}
          aria-label={t("Info")}
          title={t("Info")}
        >
          <PanelRight size={20} aria-hidden="true" />
        </Pressable>
      )}

      <div className="note-actions-overflow" ref={actionMenu.anchor}>
        <Pressable
          className="note-actions-more-btn tap-target"
          onClick={() => setMenuOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={t("More actions")} title={t("More actions")}
        >
          <MoreHorizontal size={20} />
        </Pressable>
        {menuOpen && (
          // Not on this device yet (offline before the warm-up): the menu closes and says so; the note stays.
          <OptionalPartBoundary part="note-actions-menu" onMissing={() => { closeMenu(); addToast(missingPartMessage(), "info"); }}>
            <Suspense fallback={null}><NoteActionsMenu {...props} popover={actionMenu} phone={phone} onClose={closeMenu} /></Suspense>
          </OptionalPartBoundary>
        )}
      </div>
    </div>
  );
}
