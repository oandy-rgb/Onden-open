// Every kind of data a note keeps beside its text has a row in services/exportFates.ts: what a Markdown export does with it
// (in the frontmatter, drawn, its files copied, or named in the left-out report). A new kind with no row fails here: the
// editors' storage keys, and every `_` key spelled anywhere in the server's or the shared package's code.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EDITOR_STORAGE_ATTR_KEYS } from "@onden/markdown/contract";
import { EXPORT_FATES } from "../../services/exportFates.js";

const ROOTS = ["../../", "../../../../markdown/src/"].map((path) => fileURLToPath(new URL(path, import.meta.url)));
/** `_` words in quotes that are no note attribute. */
const NOT_ATTRIBUTES = new Set(["_all", "_astro", "_blank", "_len", "_name", "_pgroonga_idx", "_task_done", "_trgm_idx"]);

const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  if (entry.isDirectory()) return entry.name === "test" || entry.name === "vendor" ? [] : sources(join(dir, entry.name));
  return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [readFileSync(join(dir, entry.name), "utf8")] : [];
});

/** Quoted `_word`s; a prefix (`_task_`) and the import's own stamps (`_import_*`, nothing a person wrote) are not keys. */
const spelled = (code: string): string[] => [...code.matchAll(/["'`](_[a-z][a-z_]*)["'`]/g)].map((m) => m[1]!)
  .filter((key) => !key.endsWith("_") && !key.startsWith("_import_") && !NOT_ATTRIBUTES.has(key));

describe("what a Markdown export does with each kind of note data", () => {
  it("is written in the table for every key the app keeps", () => {
    const kept = new Set([...EDITOR_STORAGE_ATTR_KEYS, ...ROOTS.flatMap(sources).flatMap(spelled)]);
    expect(kept.size).toBeGreaterThan(30);
    expect([...kept].filter((key) => !(key in EXPORT_FATES)).sort()).toEqual([]);
  });
});
