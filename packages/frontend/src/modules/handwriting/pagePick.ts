// Choosing pages of a PDF in 「＋ 新增一頁 › PDF…」 (AddPageSheet.tsx): a typed range, and what a file's choice hands over. Pure.

import type { PdfFileChoice } from "../../lib/pdf";

/** The page numbers a typed range names ("1-3, 5"), within 1…count; null when it cannot be read. */
export function parsePageRange(text: string, count: number): Set<number> | null {
  const out = new Set<number>();
  const parts = text.split(/[,，、\s]+/).filter(Boolean);
  if (parts.length === 0) return null;
  for (const part of parts) {
    const m = /^(\d+)(?:\s*[-–~～]\s*(\d+))?$/.exec(part);
    if (!m) return null;
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    if (from < 1 || to < from || to > count) return null;
    for (let n = from; n <= to; n++) out.add(n);
  }
  return out;
}

/** What the panel hands over for a file: every page ("all", so the pages follow the file to its end) or the numbers chosen. */
export function choiceOf(picked: { file: File; count: number | null; chosen: ReadonlySet<number> }): PdfFileChoice | null {
  if (picked.chosen.size === 0) return null;
  const all = picked.count !== null && picked.count > 0 && picked.chosen.size === picked.count;
  return { file: picked.file, pages: all ? "all" : [...picked.chosen].sort((a, b) => a - b) };
}
