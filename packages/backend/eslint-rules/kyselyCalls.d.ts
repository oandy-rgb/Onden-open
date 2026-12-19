export type KyselyCall = {
  kind: "write" | "read";
  table: string;
  fn: string;
  line: number;
  inSpineCall: boolean;
  scoped: boolean;
};
export const WRITE_CALLS: ReadonlySet<string>;
export const READ_CALLS: ReadonlySet<string>;
export const WATCHED_READ_TABLES: ReadonlySet<string>;
export const NOTE_DATA_TABLES: ReadonlySet<string>;
export const SPINE_CALLS: ReadonlySet<string>;
export const SCOPE_BUILDERS: ReadonlySet<string>;
export function kyselyCalls(source: string, file?: string): KyselyCall[];
export function kyselyReadsWatchedTable(source: string): boolean;
export function kyselyReadsNoteData(source: string): boolean;
export function kyselyWritesAny(source: string): boolean;
