import { MoreHorizontal } from "lucide-react";
import { useContext, useState } from "react";
import { useT } from "../lib/i18n";
import { Button, Menu, MenuItem, MenuSeparator, usePopover } from "./ui";
import { openSettings } from "../lib/settingsRequest";
import { ToolbarMoreContext } from "./toolbarMore";

/** The "⋯" of every page toolbar (handwriting note, PDF): the finger switch
 *  (always there), the zoom items a host has, and — when the page can be edited
 *  — clearing everything. Clearing is the host's to confirm and carry out. The
 *  finger switch is the device's finger setting (lib/inkInputPrefs): on = a
 *  finger draws with the pen tool, off = it only scrolls. */
export default function PageMoreMenu({
  fingerDraws,
  onToggleFingerDraws,
  onZoomIn,
  onZoomOut,
  onFitWidth,
  onAddPage,
  onDeletePage,
  onClearAll,
}: {
  fingerDraws: boolean;
  onToggleFingerDraws: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onFitWidth?: () => void;
  /** A notebook whose pages are listed (`note_pages`): add a page after the one on screen, delete the one on screen. The host
   *  asks before deleting. Absent when the pages cannot be changed here. */
  onAddPage?: () => void;
  onDeletePage?: () => void;
  /** Absent when the page is read-only. */
  onClearAll?: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const more = useContext(ToolbarMoreContext);
  const pop = usePopover<HTMLButtonElement>({ open, onClose: () => setOpen(false) });
  const hasZoom = onZoomIn !== undefined || onZoomOut !== undefined || onFitWidth !== undefined;
  return (
    <>
      <Button
        ref={pop.anchor}
        variant="ghost"
        size="sm"
        className={more.active ? "ink-tool-btn active" : "ink-tool-btn"}
        aria-pressed={more.active || undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("More")}
        title={t("More")}
        data-pdf-more
        onClick={() => { if (!open) more.onOpen?.(); setOpen(!open); }}
      ><MoreHorizontal size={16} /></Button>
      {open && (
        <Menu popover={pop} label={t("More")}>
          {more.items.map((item) => (
            <MenuItem key={item.id} checked={item.checked} onSelect={item.onSelect} data-ink-more-item={item.id} {...(item.dataAttr ? { [item.dataAttr]: item.id } : {})}>
              {item.icon}{item.label}
            </MenuItem>
          ))}
          {more.items.length > 0 && <MenuSeparator />}
          <MenuItem checked={fingerDraws} keepOpen data-ink-finger-draws={fingerDraws ? "on" : "off"} onSelect={onToggleFingerDraws}>
            {t("Finger draws too")}
          </MenuItem>
          <MenuItem onSelect={() => openSettings("handwriting")}>{t("Handwriting settings…")}</MenuItem>
          {hasZoom && <MenuSeparator />}
          {onZoomIn && <MenuItem onSelect={onZoomIn}>{t("Zoom in")}</MenuItem>}
          {onZoomOut && <MenuItem onSelect={onZoomOut}>{t("Zoom out")}</MenuItem>}
          {onFitWidth && <MenuItem onSelect={onFitWidth}>{t("Fit width")}</MenuItem>}
          {(onAddPage || onDeletePage) && <MenuSeparator />}
          {onAddPage && <MenuItem data-page-add onSelect={onAddPage}>{t("Add a page after this one…")}</MenuItem>}
          {onDeletePage && <MenuItem danger data-page-delete onSelect={onDeletePage}>{t("Delete this page…")}</MenuItem>}
          {onClearAll && (
            <>
              <MenuSeparator />
              <MenuItem danger onSelect={onClearAll}>{t("Clear all annotations")}</MenuItem>
            </>
          )}
        </Menu>
      )}
    </>
  );
}
