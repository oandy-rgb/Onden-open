import { openTextStyle } from "../lib/textStyleRequest";
import { Suspense, useState } from "react";
import { Download, Eye, History, Pencil, Search, ChevronRight } from "lucide-react";
import { otherView } from "../lib/viewSwitch";
import { useT } from "../lib/i18n";
import { NOTE_HEADER_ACTIONS, writeErrors, type NoteActionId } from "../lib/data";
import { addToast } from "../lib/appStore";
import { Menu, MenuItem, MenuSeparator, type PopoverState } from "./ui";
import { lazyWithReload } from "../lib/lazyWithReload";
import type { NoteActionsProps } from "./NoteActions";
import { NoteFunctionItems } from "./NoteFunctionItems";
import { StartElsewhereMenuItem } from "./StartElsewhereMenuItem";

// The note's counts pull in the Markdown parser, so the block is loaded when the menu opens.
const NoteStatsBlock = lazyWithReload(() => import("./NoteStatsBlock"));

/** The open ⋯ of NoteActions (a popover on a wide screen, a bottom sheet on a phone): what it
 *  holds loads on the first opening, so none of it is in the boot JS. */
export default function NoteActionsMenu({ popover: actionMenu, phone, onClose, ...props }: NoteActionsProps & {
  popover: PopoverState<HTMLDivElement>; phone: boolean; onClose: () => void;
}) {
  const t = useT();
  const { actions } = props;
  const [exportOpen, setExportOpen] = useState(false);
  const [displayOpen, setDisplayOpen] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const [fileFailed, setFileFailed] = useState(false);

  const closeMenu = onClose;
  const exporting = fileBusy || props.exportBusy;
  const offered = (id: NoteActionId) => NOTE_HEADER_ACTIONS.includes(id) && actions.has(id);
  const showHistory = offered("version-history") && !!props.onVersionHistory;
  const showCopyMarkdown = offered("copy-markdown") && !!props.onCopyMarkdown;
  const showExport = offered("export");
  const displayRows = props.displayRows ?? [];
  const showDisplay = offered("display") && displayRows.length > 0;
  const showTextStyle = offered("text-style");
  const startPlace = offered("start-elsewhere") ? props.place : undefined;
  const showDuplicate = offered("duplicate");
  const showPutBack = offered("put-back-on-tree") && !!props.onPutBack;
  const showDelete = offered("delete");

  const runFileAction = async (action: () => void | Promise<boolean>) => {
    if (exporting) return;
    setFileBusy(true);
    setFileFailed(false);
    try {
      const accepted = await action();
      if (accepted === false) setFileFailed(true);
      else closeMenu();
    } catch (error) {
      writeErrors.report(error, addToast);
      setFileFailed(true);
    } finally { setFileBusy(false); }
  };

  // The export choices, the same in the desktop submenu and the phone sheet.
  const exportRows = (
    <>
      {showCopyMarkdown && (
        <MenuItem keepOpen disabled={exporting} onSelect={() => { void runFileAction(props.onCopyMarkdown!); }}>{t("Copy Markdown")}</MenuItem>
      )}
      <MenuItem keepOpen disabled={exporting} onSelect={() => { void runFileAction(() => props.onExport("markdown")); }}>{t("Markdown file")}</MenuItem>
      <MenuItem keepOpen disabled={exporting} onSelect={() => { void runFileAction(() => props.onExport("markdown", { partLinks: "footnote" })); }}>{t("Markdown file (paragraph links as footnotes)")}</MenuItem>
      <MenuItem keepOpen disabled={exporting} onSelect={() => { void runFileAction(() => props.onExport("markdown", { partLinks: "obsidian" })); }}>{t("Markdown file (Obsidian compatible)")}</MenuItem>
      <MenuItem keepOpen disabled={exporting} onSelect={() => { void runFileAction(() => props.onExport("html")); }}>{t("HTML")}</MenuItem>
      {/* Printing closes the menu: the print window takes over, and on a phone the sheet would cover the notice that says why not. */}
      <MenuItem disabled={exporting} onSelect={() => { void props.onExport("pdf"); }}>{t("Print / save as PDF")}</MenuItem>
      <MenuItem keepOpen disabled={exporting} onSelect={() => { void runFileAction(() => props.onExport("docx", { font: "sans" })); }}>{t("Word (sans-serif)")}</MenuItem>
      <MenuItem keepOpen disabled={exporting} onSelect={() => { void runFileAction(() => props.onExport("docx", { font: "serif" })); }}>{t("Word (serif)")}</MenuItem>
      <p className="note-actions-export-help">{t("Exports include the current text. HTML and PDF keep images as links; Word embeds them. HTML, PDF and Word need a connection.")}</p>
      {exporting && <p className="note-actions-export-help" role="status">{t("Preparing export…")}</p>}
      {fileFailed && <p className="note-actions-export-help" role="status">{t("The export did not finish. You can try again.")}</p>}
    </>
  );

  // Its two lines are held while it loads, so the menu (or sheet) does not grow under the finger when they arrive.
  const statsSpace = <div className="note-actions-stats" aria-hidden="true"><span className="note-actions-stats-main">{"\u00a0"}</span><span className="note-actions-stats-sub">{"\u00a0"}</span></div>;
  const statsBlock = props.stats && <Suspense fallback={statsSpace}><NoteStatsBlock nodeId={props.stats.nodeId} body={props.stats.body} createdAt={props.stats.createdAt} /></Suspense>;
  const phoneEditor = props.phoneEditor;
  const tiles = (
    <div className="note-sheet-tiles">
      {phoneEditor?.onFind && (
        <MenuItem className="note-sheet-tile" onSelect={phoneEditor.onFind}><Search size={20} aria-hidden="true" /><span>{t("Find")}</span></MenuItem>
      )}
      {phoneEditor?.view && (
        <MenuItem className="note-sheet-tile" onSelect={() => phoneEditor.onSetView(otherView(phoneEditor.view!))}>
          {phoneEditor.view === "edit" ? <Eye size={20} aria-hidden="true" /> : <Pencil size={20} aria-hidden="true" />}
          <span>{phoneEditor.view === "edit" ? t("Preview") : t("Edit")}</span>
        </MenuItem>
      )}
      {showHistory && (
        <MenuItem className="note-sheet-tile" onSelect={props.onVersionHistory!}><History size={20} aria-hidden="true" /><span>{t("History")}</span></MenuItem>
      )}
      {showExport && (
        <MenuItem keepOpen className="note-sheet-tile" aria-haspopup="menu" aria-expanded={exportOpen} onSelect={() => setExportOpen((v) => !v)}>
          <Download size={20} aria-hidden="true" /><span>{t("Export")}</span>
        </MenuItem>
      )}
    </div>
  );

  return (
    <>
        {phone && (
          <Menu popover={actionMenu} sheet className="note-actions-sheet" label={t("More actions")}>
            {statsBlock}
            {tiles}
            {exportOpen && <div className="note-sheet-group note-sheet-export" role="group" aria-label={t("Export as")}>{exportRows}</div>}
            {showTextStyle && (
              <div className="note-sheet-group">
                <MenuItem onSelect={() => openTextStyle(actionMenu.anchor.current)}>{t(actions.label("text-style"))}</MenuItem>
              </div>
            )}
            {showPutBack && (
              <div className="note-sheet-group">
                <MenuItem onSelect={props.onPutBack!}>{t(actions.label("put-back-on-tree"))}</MenuItem>
              </div>
            )}
            {startPlace && <StartElsewhereMenuItem {...startPlace} group="note-sheet-group" />}
            {showDuplicate && (
              <div className="note-sheet-group">
                <MenuItem onSelect={props.onDuplicate}>{t(actions.label("duplicate"))}</MenuItem>
              </div>
            )}
            {props.functions && <NoteFunctionItems sheet {...props.functions} />}
            {showDelete && (
              <div className="note-sheet-group">
                <MenuItem danger onSelect={props.onDelete}>{t(actions.label("delete"))}</MenuItem>
              </div>
            )}
          </Menu>
        )}
        {!phone && (
          <Menu popover={actionMenu} className="note-actions-pop" label={t("More actions")}>
            {statsBlock}
            {showHistory && <MenuItem onSelect={props.onVersionHistory!}>{t(actions.label("version-history"))}</MenuItem>}
            {showPutBack && <MenuItem onSelect={props.onPutBack!}>{t(actions.label("put-back-on-tree"))}</MenuItem>}
            {startPlace && <StartElsewhereMenuItem {...startPlace} />}
            {showDuplicate && <MenuItem onSelect={props.onDuplicate}>{t(actions.label("duplicate"))}</MenuItem>}
            {showExport && (
              <div className="note-actions-submenu">
                <MenuItem
                  keepOpen
                  aria-haspopup="menu"
                  aria-expanded={exportOpen}
                  className="note-actions-submenu-trigger"
                  onSelect={() => setExportOpen((v) => !v)}
                >
                  {t(actions.label("export"))}<ChevronRight size={16} className="note-actions-submenu-caret" />
                </MenuItem>
                {exportOpen && <div className="note-actions-export-options" role="menu" aria-label={t("Export as")}>{exportRows}</div>}
              </div>
            )}
            {showDisplay && (
              <div className="note-actions-submenu">
                <MenuItem
                  keepOpen
                  aria-haspopup="menu"
                  aria-expanded={displayOpen}
                  className="note-actions-submenu-trigger"
                  onSelect={() => setDisplayOpen((v) => !v)}
                >
                  {t(actions.label("display"))}<ChevronRight size={16} className="note-actions-submenu-caret" />
                </MenuItem>
                {displayOpen && (
                  <div className="note-actions-export-options" role="menu" aria-label={t("Display")}>
                    {displayRows.map((row) => (
                      <MenuItem key={row.id} checked={row.pressed}
                        onSelect={row.run}>{t(row.label)}</MenuItem>
                    ))}
                  </div>
                )}
              </div>
            )}
            {showTextStyle && <MenuItem onSelect={() => openTextStyle(actionMenu.anchor.current)}>{t(actions.label("text-style"))}</MenuItem>}
            {props.functions && <NoteFunctionItems {...props.functions} />}
            {showDelete && (
              <>
                <MenuSeparator />
                <MenuItem danger onSelect={props.onDelete}>{t(actions.label("delete"))}</MenuItem>
              </>
            )}
          </Menu>
        )}
    </>
  );
}
