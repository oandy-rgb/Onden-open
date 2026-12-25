// Errors the local database worker reports by code, so the UI decides by the
// code and translates its own text, never by comparing an English message.

/** `local_copy_unresponsive`: the worker did not answer (hung, timed out, crashed); says nothing about the copy on disk. */
export type LocalDbErrorCode = "backup_foreign_account" | "backup_empty" | "local_copy_unavailable" | "local_copy_unresponsive" | "local_copy_too_new";

export class LocalDbError extends Error {
  constructor(readonly code: LocalDbErrorCode, message: string) {
    super(message);
    this.name = "LocalDbError";
  }
}

/** The refusal of a copy that a newer build wrote (localDbSchema opens it; the worker keeps refusing after). */
export function copyTooNewError(): LocalDbError {
  return new LocalDbError("local_copy_too_new", "The local copy was written by a newer version");
}

export function localDbErrorCode(error: unknown): LocalDbErrorCode | null {
  return error instanceof LocalDbError ? error.code : null;
}
