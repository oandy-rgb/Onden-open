-- 244: the ledger of the PDF page conversion (docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md §4.3, step 5).
--
-- Adds one table and changes no row of any other. The conversion itself is NOT run by this migration or by the server's
-- boot: it is the script packages/backend/scripts/convertPdfNotes.ts, run by hand once the owner has looked at its dry
-- run (services/pdfPageConversion.ts). When it runs it changes data: per older PDF note, as one write of the system job
-- "pdf-page-conversion" with events, it sets `note_pages` (and `note_ink`, `pdf_text`), adds the 「PDF」 and 「內容」 tab
-- records, may empty the body (only text nobody saved: the PDF's text, moved to `pdf_text`) and removes `pdf_url` and
-- `ink_data`. This table keeps, per converted note, what that write replaced and what it wrote, so that:
--   * the script's `--restore` puts a note back as it was (a new write, refused when the note changed since);
--   * the dry run and the owner's check count what was done.
-- Rerunning the conversion does not read this table (it looks at the note's shape: `pdf_url` and no `note_pages`).
--
-- One row per conversion; `restored_at` is set when it was put back (a note converted again gets a new row).
--   before_attributes  { pdf_url: {value, value_type, is_inheritable, source}, ink_data: {…} | null }
--   body_before        the body the conversion emptied, null when it left the body alone
--   view_ids           the tab records it added (handwriting "PDF", 「內容」)
--   after_hashes       sha256 of what it wrote: { note_pages, note_ink, pdf_text, body } (null = not written / empty body)
-- Server-local bookkeeping: not replicated, not in a backup (as board_ink_moves).
-- `node_id` is a foreign key: a rewrite of note ids follows it (like 201 did), and a note purged for good takes its rows with it (nothing is left to put back).

CREATE TABLE IF NOT EXISTS pdf_page_conversions (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  node_id uuid NOT NULL REFERENCES content_nodes(id) ON DELETE CASCADE,
  converted_at timestamptz NOT NULL DEFAULT now(),
  before_attributes jsonb NOT NULL,
  body_before text,
  view_ids text[] NOT NULL DEFAULT '{}',
  after_hashes jsonb NOT NULL,
  restored_at timestamptz
);

-- A note has at most one conversion that was not put back.
CREATE UNIQUE INDEX IF NOT EXISTS pdf_page_conversions_open ON pdf_page_conversions (node_id) WHERE restored_at IS NULL;
