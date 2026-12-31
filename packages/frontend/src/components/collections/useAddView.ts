import { useCallback, useMemo } from "react";
import { HANDWRITING_LAYOUT } from "@onden/markdown";
import { CONTENT_LAYOUT } from "@onden/markdown/contract";
import { FileText, LayoutDashboard, type LucideIcon } from "lucide-react";
import { useT } from "../../lib/i18n";
import { useCanvasImported } from "../../hooks/useModuleFilter";
import { NOTE_VIEW_MODULES } from "../../modules";
import { useHiddenLayouts, type useViewTabActions } from "../viewTabs";
import { CANVAS_TAB, CONTENT_TAB, freeViewName, type ViewTab } from "../../lib/viewTabs";
import { reads } from "../../lib/data";
import { isWhiteboardLayout } from "../../lib/whiteboardNote";

// The one answer to 「what can be added to this page, and what happens when it
// is chosen」 (a kind the page already has: go to its tab): the 「＋」 of a page's tab row, a note's and a tag's.

/** `present`: the page already has a tab of this kind, so choosing it goes there instead of adding. */
type LayoutChoice = { layout: string; title: string; Icon: LucideIcon; present?: boolean };

export type AddViewSource = {
  /** 「內容」 when the note's tab is hidden, the whiteboard when it is on and the page has none, then a note's views. */
  choices: LayoutChoice[];
  busy: boolean;
  /** Add the view and open its tab. A refusal was reported by the writer; nothing opens. */
  add: (choice: LayoutChoice) => Promise<void>;
};

type Tabs = ReturnType<typeof useViewTabActions>;

/** Whether the note's own content is already a page surface — a handwriting note (`ink_data`) or a PDF (`pdf_url`):
 *  choosing 「手寫」 there opens its content (two drawings on one note would be two things for the later conversion of
 *  the old kinds to merge, and a PDF's export skips them). Asked when 「手寫」 is chosen, not when the menu opens: the
 *  answer needs a read (`ink_data` is the whole drawing), and a row waiting for it joined the open menu late. */
async function contentIsPages(noteId: string): Promise<boolean> {
  try {
    const stored = await reads.notes.attributeValues(noteId, ["ink_data", "pdf_url"] as const);
    return stored.ink_data != null || !!stored.pdf_url;
  } catch { return false; }
}

export function useAddView(args: {
  ownerId?: string;
  tabs: readonly ViewTab[];
  actions: Tabs;
  ownerKind: "tag" | "node";
  onSelect: (key: string) => void;
}): AddViewSource {
  const { ownerId, tabs, actions, ownerKind, onSelect } = args;
  const t = useT();
  const canvasImported = useCanvasImported();
  const offerWhiteboard = canvasImported && !tabs.some((tab) => tab.kind === "canvas");
  // A tag's list is always a tab, so only a note whose 「內容」 was removed is offered it back.
  const offerContent = ownerKind === "node" && !tabs.some((tab) => tab.kind === "content");
  // A kind the page already has a tab of is listed as there; choosing it opens that tab.
  const firstTabOf = useCallback((layout: string) => tabs.find((tab) => tab.kind === "view" && tab.view?.layout === layout)?.key ?? null, [tabs]);
  const hidden = useHiddenLayouts(ownerKind);
  const choices = useMemo<LayoutChoice[]>(() => [
    ...(offerContent ? [{ layout: CONTENT_LAYOUT, title: "Content", Icon: FileText }] : []),
    ...(offerWhiteboard ? [{ layout: "canvas", title: "Canvas", Icon: LayoutDashboard }] : []),
    // A way of seeing this note drawn from its own text (「簡報」), while its module is on.
    ...NOTE_VIEW_MODULES.filter((mod) => ownerKind === "node" && !hidden.has(mod.id))
      .map((mod) => ({ layout: mod.id, title: mod.library.title, Icon: mod.library.Icon, ...(firstTabOf(mod.id) ? { present: true } : {}) })),
  ], [offerContent, offerWhiteboard, firstTabOf, hidden, ownerKind]);
  const { create, addWhiteboard, addContent, whileBusy } = actions;

  const add = useCallback(async (picked: LayoutChoice) => {
    // Shown only once the write was accepted: a refused one was reported by the writer, and nothing opens.
    const openContent = async () => { if (!offerContent || await addContent()) onSelect(CONTENT_TAB); };
    if (picked.layout === CONTENT_LAYOUT) { await openContent(); return; }
    if (isWhiteboardLayout(picked)) { await addWhiteboard(); onSelect(CANVAS_TAB); return; }
    const existing = firstTabOf(picked.layout);
    if (existing) { onSelect(existing); return; }
    if (picked.layout === HANDWRITING_LAYOUT && ownerId && await whileBusy(() => contentIsPages(ownerId))) { await openContent(); return; }
    const id = await create({ name: freeViewName(t(picked.title), actions.takenNames), layout: picked.layout, visible_fields: [] });
    if (id) onSelect(id);
  }, [addContent, addWhiteboard, create, firstTabOf, offerContent, onSelect, ownerId, actions.takenNames, whileBusy, t]);

  return { choices, busy: actions.busy, add };
}
