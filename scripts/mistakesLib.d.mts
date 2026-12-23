export const ENTRY_DIR: string;
export const ARCHIVE_DIR: string;
export const HOWTO_FILE: string;
export const CASES: string[];
export const SECOND_TIME: string;
export const KINDS: string[];
export const SCRIPT_TEST_NAME: string;
export const FIELDS: string[];
export const HEADING_RE: RegExp;
export const ENTRY_FILE_RE: RegExp;
export interface CitedTest { file: string; name: string }
export interface Entry {
  key: string; heading: string | null; shaped: boolean; happened: string; kind: string; guard: string;
  cases: string[]; earlier: string; tests: CitedTest[]; notYet: string | null; exempt: string | null;
}
export function entryFileName(heading: string): string;
export function entryTemplate(heading: string): string;
export function testId(t: CitedTest): string;
export function parseEntryFile(fileName: string, text: string): Entry;
export function entryProblems(fileName: string, text: string, opts: { exists: (repoPath: string) => boolean }): string[];
export function readEntries(root: string): Entry[];
export function mistakesProblems(root: string): string[];
export function citedTestProblems(entries: Entry[], resolve: (file: string, name: string) => { ok: boolean; why?: string }): string[];
