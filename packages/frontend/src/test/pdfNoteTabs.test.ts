// A PDF note's tabs (@onden/markdown/note-pages pdfNoteShape: what a new upload and the server's conversion of an older PDF note both
// write, services/pdfPageConversion.ts) as the tab row draws them: 「PDF」 first and the page opens on it; 「內容」 hidden, or second when
// the note has the person's own text; 「＋」 can add it back (lib/viewTabs).
import { describe, expect, it } from "vitest";
import { pagesFromPdfUrl, pdfNoteShape } from "@onden/markdown/note-pages";

const PDF_TAB_NAME = "PDF";
import { CONTENT_TAB, buildViewTabs, defaultTabKey } from "../lib/viewTabs";
import type { SavedView } from "../lib/ownerViews";

/** The records as the server lists them for the note (a view id each). */
const recordsOf = (showContent: boolean): SavedView[] =>
  pdfNoteShape({ pages: pagesFromPdfUrl("/api/media/a.pdf"), pdfText: { pdf: "text" }, showContent }).tabs.map((tab, i) =>
    ({ id: `v${i}`, node_id: "n", name: tab.name, layout: tab.layout, filters: [], sorts: [], group_by: null, visible_fields: [], layout_config: tab.layout_config ?? {}, pin_order: tab.pin_order }) as unknown as SavedView);
const tabsOf = (views: SavedView[]) => buildViewTabs({ views, canvasImported: true, earnsWhiteboard: false, canManage: true, contentName: "內容", whiteboardName: "白板", contentRemovable: true });

describe("a PDF note's tabs", () => {
  it("「PDF」 is the only tab and the page opens on it; 「內容」 is not shown", () => {
    const tabs = tabsOf(recordsOf(false));
    expect(tabs.map((tab) => tab.name)).toEqual([PDF_TAB_NAME]);
    expect(defaultTabKey(tabs)).toBe("v0");
    expect(tabs.some((tab) => tab.key === CONTENT_TAB)).toBe(false);
  });

  it("with the person's own text, 「內容」 shows second and the page still opens on 「PDF」", () => {
    const tabs = tabsOf(recordsOf(true));
    expect(tabs.map((tab) => tab.key)).toEqual(["v0", CONTENT_TAB]);
    expect(defaultTabKey(tabs)).toBe("v0");
  });

  it("negative control: a note without these records (an older PDF note) opens on 「內容」", () => {
    expect(defaultTabKey(tabsOf([]))).toBe(CONTENT_TAB);
  });
});
