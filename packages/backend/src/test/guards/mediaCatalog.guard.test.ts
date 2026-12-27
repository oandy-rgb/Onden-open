// Guard: every file this server writes into the media store is recorded, and "what still names stored content" is said once
// (docs/architecture/proposals/attachment-replication-2026-12-13.md §11 batch 1).
//   * Only services/media.ts writes media bytes (MediaFiles.write), and the device rail that copies them. Each of its functions that writes records the file in the
//     catalog (mediaCatalog.recordMediaFile) — except storeGeneratedMedia, a published handwriting page, which is recorded as a
//     generated file (generated_media) and never catalogued; and restoreMediaFile, which hands the bytes' hash to its caller,
//     backupRestore.ts, which records it in the restore's transaction.
//   * The places that can name a blob, a big drawing's value or a media file are written in services/contentReferences.ts only:
//     the event value paths and the media URL search in a DELETE or a "still referenced" check appear nowhere else.
// These read source text, so a failure names the file and the line.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");

function sources(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sources(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [relative(SRC, path)] : [];
  });
}

/** Source with comment-only lines removed, as [line number, text]. */
function codeLines(file: string): Array<[number, string]> {
  return readFileSync(join(SRC, file), "utf8").split("\n")
    .map((text, i): [number, string] => [i + 1, text])
    .filter(([, text]) => !/^\s*(\/\/|\/\*|\*)/.test(text));
}

const MEDIA_WRITE = /\b(?:mediaFiles\(\)|files)\.write(?:IfAbsent)?\(/;
// The implementations of MediaFiles themselves (disk, OPFS, IndexedDB) write bytes for their callers.
const STORAGE_IMPLEMENTATIONS = ["services/mediaFiles.ts", "browser/mediaStorage.ts"];
// The attachment rail of a paired device: it copies the bytes of a name the notes already say (services/workspaceMedia.ts
// keepIfAbsent). Which record the receiving side keeps for it is batch 2 of the proposal.
const COPIES_WITHOUT_RECORD = "services/workspaceMedia.ts:";

/** The top-level functions of `file` (name → body text), by `export async function` / `async function` headers. */
function functions(file: string): Map<string, string> {
  const text = readFileSync(join(SRC, file), "utf8");
  const heads = [...text.matchAll(/^(?:export )?(?:async )?function (\w+)/gm)];
  return new Map(heads.map((m, i) => [m[1]!, text.slice(m.index, heads[i + 1]?.index ?? text.length)]));
}

describe("every media file written is recorded", () => {
  it("only services/media.ts writes media bytes", () => {
    const writers = sources().filter((f) => !STORAGE_IMPLEMENTATIONS.includes(f))
      .flatMap((file) => codeLines(file).filter(([, t]) => MEDIA_WRITE.test(t)).map(([n, t]) => `${file}:${n}: ${t.trim()}`));
    expect(writers.length).toBeGreaterThan(0);
    expect(writers.filter((w) => !w.startsWith("services/media.ts:") && !w.startsWith(COPIES_WITHOUT_RECORD))).toEqual([]);
  });

  it("each function of media.ts that writes bytes records them", () => {
    // writeNewMedia is storeMedia's write (the room check, then the bytes): a call of it is a write of the caller's, which records it.
    const WRITES = /\b(?:mediaFiles\(\)|files)\.write(?:IfAbsent)?\(|\bwriteNewMedia\(/;
    const writing = [...functions("services/media.ts")].filter(([name, body]) => name !== "writeNewMedia" && WRITES.test(body));
    expect(writing.map(([name]) => name).sort()).toEqual(["restoreMediaFile", "storeGeneratedMedia", "storeMedia"]);
    for (const [name, body] of writing) {
      if (name === "storeGeneratedMedia") expect(body, name).toContain('insertInto("generated_media")');
      else if (name === "restoreMediaFile") expect(body, name).toMatch(/kind: "written", bytes: /);
      else expect(body.split(WRITES).length - 1, `${name}: one recordMediaFile per write`).toBeLessThanOrEqual(body.split("recordMediaFile(").length - 1);
    }
  });

  it("a restore records every file it wrote", () => {
    const restore = readFileSync(join(SRC, "services/backupRestore.ts"), "utf8");
    expect(restore).toContain("restoreMediaFile(");
    expect(restore).toMatch(/uploadId, \[\.\.\.written, \.\.\.shared\], attachmentsLeftOut/);
    expect(restore).toMatch(/for \(const file of attachments\) \{\s*await recordMediaFile\(/);
  });
});

describe("what still names stored content is said once", () => {
  const DELETES_CONTENT = /DELETE FROM (?:blobs|ink_manifests|ink_chunks)\b|deleteFrom\("(?:blobs|ink_manifests|ink_chunks)"\)|\bremoveMediaFiles\(/;
  // Who may delete stored content without asking contentReferences.ts, each with why.
  // ratchet:list CONTENT_DELETERS_WITHOUT_REFERENCES
  const OWN_RULE: Record<string, string> = {
    "services/media.ts": "defines removeMediaFiles: its callers decided",
    "db.ts": "clearing a cancelled join: blobs go only when no workspace is left, so nothing can name them",
    "modules/website/publishing/handwritingPages.ts": "a generated page is named by the stored snapshot only: the page the latest publish no longer names goes",
  };

  it("every file that deletes stored content asks contentReferences.ts", () => {
    const deleters = sources().filter((f) => f !== "services/contentReferences.ts" && codeLines(f).some(([, t]) => DELETES_CONTENT.test(t)));
    expect(deleters.length).toBeGreaterThan(0);
    const unasked = deleters.filter((f) => !(f in OWN_RULE) && !readFileSync(join(SRC, f), "utf8").includes("/contentReferences.js\""));
    expect(unasked).toEqual([]);
  });

  it("the event paths that name stored content and the media-URL scans are written in contentReferences.ts only", () => {
    const SQL_VALUE_PATH = /->>'(?:incoming_value_ref|overridden_value_ref|submitted_value_ref)'|strpos\([^)]*\b(?:b\.content|kept_value|h\.value)\b/;
    const offenders = sources().filter((f) => f !== "services/contentReferences.ts")
      .flatMap((file) => codeLines(file).filter(([, t]) => SQL_VALUE_PATH.test(t)).map(([n, t]) => `${file}:${n}: ${t.trim()}`));
    expect(offenders).toEqual([]);
  });

  it("every named source has its SQL", () => {
    // the places listed in contentReferences.ts's header comments, one clause each: nine for a blob, ten for a media file
    const BLOB_REFERENCE_SOURCES = { length: 9 }, MEDIA_REFERENCE_SOURCES = { length: 10 };
    // the definition, and the fragments it takes from the owners of those tables (shownBody.ts: the stored body and the text a note
    // shows; mediaOwners.ts: field values)
    const text = ["services/contentReferences.ts", "services/shownBody.ts", "services/mediaOwners.ts", "services/inkChunks.ts"]
      .map((f) => readFileSync(join(SRC, f), "utf8")).join("\n");
    // one SQL clause per source: a source added to the list without its clause (or the other way round) fails here
    const blobClauses = ["'body_hash'", "'value_ref'", "'prev_field_values'->>'value_ref'", "'incoming_value_ref'", "'overridden_value_ref'",
      "'submitted_value_ref'", "FROM note_versions v WHERE v.content_hash = b.hash", "FROM ${BODY_BASES_SQL} bb WHERE bb.hash = b.hash", "FROM ${SHOWN_BODY_HASHES_SQL} sb WHERE sb.hash = b.hash"];
    expect(blobClauses).toHaveLength(BLOB_REFERENCE_SOURCES.length);
    for (const clause of blobClauses) expect(text, clause).toContain(clause);
    const mediaClauses = ["strpos(lower(coalesce(n.markdown, ''))", "lower(coalesce(${sql.raw(SHOWN_MARKDOWN_OF_N)}", "strpos(lower(n.title)", "n.presentation::text",
      "EXISTS (SELECT 1 FROM node_attributes a", "s.kept_value ? 'text'", "FROM blobs b WHERE", "filesNamedInChunks(workspaceId", "FROM snapshot_media sm", "JOIN stickers st ON"];
    expect(mediaClauses).toHaveLength(MEDIA_REFERENCE_SOURCES.length);
    for (const clause of mediaClauses) expect(text, clause).toContain(clause);
    expect(text, "a large value's chunks, whole and across a cut").toContain("FROM ink_chunks c, regexp_matches");
    expect(text, "a large value's chunks, whole and across a cut").toContain("FROM ink_chunks cut");
    expect(text, "kept value or other head: the other head").toContain("FROM sync_stamp_heads h WHERE h.workspace_id");
  });
});
