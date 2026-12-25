// Two refusals the database raises from inside a trigger, wherever the write came from, turned into coded errors where a transaction or savepoint ends (db.ts), so every
// caller (mutate, a cascade, a restore, a route) sees one 409 and no path has to know the SQLSTATE. A leaf file: db.ts imports it.
//   ON001  a write that is not a person's (a system or background job, an AI) to a unit that holds a conflict nobody has looked at (migration 206 sync_stamp_put_over).
//          Nothing is wrong with the write: it waits for the person's choice, which may take days. Work that can run later asks isWaitingForAChoice and is kept
//          (services/outbox.ts, services/dispatcherQueue.ts, services/agentSessions.ts finish), never counted as failed.
//   ON237  a person or AI operator made or changed on a node that joined from another (migration 237 actors_written_on_the_centre): they are written on the main server.
import { CodedStatusError } from "../statusError.js";

/** The refusal's code: what a waiting row keeps to be found again (services/outbox.ts). */
export const UNIT_IN_CONFLICT = "sync_unit_in_conflict";

// An AI reads the words as they are (services/agentTools/safeError.ts), so they say what to do.
class UnitInConflictError extends CodedStatusError {
  constructor() {
    super(409, UNIT_IN_CONFLICT,
      "this note has two versions and nobody has chosen between them yet: ask the user to choose one first, and do not retry until they have");
  }
}

/** Was the write refused only because a person has not chosen between two versions yet? */
export const isWaitingForAChoice = (error: unknown): boolean => error instanceof UnitInConflictError;

class ActorsOnTheCentreError extends CodedStatusError {
  constructor() { super(409, "actors_on_main_server", "people and AI operators are added and changed on the main server; this device takes them from there"); }
}

/** The error to throw in place of `error`: one of the above for its SQLSTATE, `error` itself otherwise. */
export const translateUnitInConflict = (error: unknown): unknown => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ON001" ? new UnitInConflictError() : code === "ON237" ? new ActorsOnTheCentreError() : error;
};
