// Converts the PDF notes made before `note_pages` to a PDF note's shape (services/pdfPageConversion.ts; proposal
// docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md §4, step 5). Run by hand on the server, never by the app.
//
//   DATABASE_URL=… tsx scripts/convertPdfNotes.ts                 the dry run: writes NOTHING, prints what each note would become
//   DATABASE_URL=… tsx scripts/convertPdfNotes.ts --apply         converts (only after the owner said yes to the dry run's numbers)
//   DATABASE_URL=… tsx scripts/convertPdfNotes.ts --restore       the dry run of putting the converted notes back
//   DATABASE_URL=… tsx scripts/convertPdfNotes.ts --restore --apply   puts them back
//   --workspace <uuid>   only that workspace        --ids   also print each note's workspace and note id (for the operator)
//
// Each note is one transaction of the system job; stopped half way, rerun it: a converted note is not seen again. Prints counts and,
// per note, numbers only (never a title or text). Exit code 1 when a note that should have changed was left.

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const restore = args.includes("--restore");
const withIds = args.includes("--ids");
const at = args.indexOf("--workspace");
const workspaceId = at >= 0 ? args[at + 1] : undefined;
const known = new Set(["--apply", "--restore", "--ids", "--workspace", workspaceId]);
const unknown = args.filter((a) => !known.has(a));
if (unknown.length > 0 || (at >= 0 && !workspaceId)) {
  console.error(`unknown arguments: ${unknown.join(" ") || "--workspace needs an id"}`);
  process.exit(2);
}

const { convertPdfNotes, restorePdfNotes } = await import("../src/services/pdfPageConversion.js");
const { pool } = await import("../src/db.js");
const scope = { dryRun: !apply, ...(workspaceId ? { workspaceId } : {}) };
const id = (n: { workspaceId: string; noteId: string }) => (withIds ? ` ${n.workspaceId} ${n.noteId}` : "");
const counts = new Map<string, number>();
const count = (key: string, by = 1) => counts.set(key, (counts.get(key) ?? 0) + by);
let left = 0;
let inkCameBack: Array<{ workspaceId: string; noteId: string }> = [];

console.log(apply ? (restore ? "PUTTING BACK converted PDF notes" : "CONVERTING older PDF notes") : `dry run (nothing is written)${restore ? ": putting back" : ""}`);
if (restore) {
  const notes = await restorePdfNotes(scope);
  notes.forEach((n, i) => {
    const what = n.outcome === "left" ? `left: ${n.reason}` : n.outcome;
    count(what);
    if (n.outcome === "left") left++;
    console.log(`  #${i + 1}${id(n)} ${what}`);
  });
} else {
  const report = await convertPdfNotes(scope);
  const notes = report.notes;
  inkCameBack = report.inkCameBack;
  // The same split as the read-only preview (pdf-notes-preview.sql): in use / in the trash.
  const where = (n: { inTrash: boolean }) => (n.inTrash ? "trash" : "in use");
  notes.forEach((n, i) => {
    const place = n.inTrash ? " [trash]" : "";
    if (n.outcome === "left") {
      count(`${where(n)} · left: ${n.reason}`);
      left++;
      console.log(`  #${i + 1}${id(n)}${place} left: ${n.reason}`);
      return;
    }
    count(`${where(n)} · ${n.outcome}`);
    if (n.strokes > 0) count(`${where(n)} · with strokes`);
    count(`${where(n)} · strokes`, n.strokes);
    if (n.inkFromOlderFields) count(`${where(n)} · strokes read from the older per-page form`);
    count(`${where(n)} · body ${n.body}`);
    if (n.bodyFilledLater) count(`${where(n)} · body moved although saved after the note was made (still the upload's form)`);
    console.log(`  #${i + 1}${id(n)}${place} ${n.outcome}: strokes ${n.strokes} on ${n.inkPages} page(s)${n.inkFromOlderFields ? " (from the older per-page form)" : ""}; body ${n.body}${n.body === "moved" ? ` (${n.textChars} characters to pdf_text${n.bodyFilledLater ? "; saved after the note was made, still the upload's form" : ""})` : ""}; tabs shown: ${n.tabsShown.join(", ")}`);
  });
}
if (!restore) {
  if (inkCameBack.length > 0) {
    console.log(`converted notes that have an ink_data again (an older device saved strokes after the conversion; not shown, kept in that value): ${inkCameBack.length}`);
    for (const n of inkCameBack) console.log(`  ${withIds ? `${n.workspaceId} ${n.noteId}` : "(run with --ids to list them)"}`);
  }
}
console.log("totals:");
for (const [key, n] of [...counts].sort()) console.log(`  ${key}: ${n}`);
if (counts.size === 0) console.log("  nothing to do");
await pool.end();
process.exit(apply && left > 0 ? 1 : 0);
