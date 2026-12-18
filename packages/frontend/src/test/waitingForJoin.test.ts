// Whether the database waits for another device's notes (lib/data reads.workspace.waitingForJoin), which every writer the app runs on its own asks first
// (test/guards/effectWritesWaitForJoin.guard.test.ts). While a join RUNS it waits too: the owner's 2026-12-14 join failed half way, the app had meanwhile made
// today's note (the readiness answered "a join is running", read as "not waiting"), the note landed in the empty database once the join was given up, and the
// next try was refused as not empty.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import { reads } from "../lib/data";
import type { SnapshotReadiness } from "../lib/deviceFile";

const holds = { own_notes: 0, trash: 0, own_tags: 0, spaces: 0, files: 0, prefs: 0 };
/** The readiness route answers `answer` (a refusal when it is an error). */
const answers = (answer: SnapshotReadiness | Error) =>
  vi.spyOn(reads.workspace, "snapshotReadiness").mockImplementation(() => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)));

describe("reads.workspace.waitingForJoin", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("waits while the database is empty and a join is offered, and while a join runs (either answer of it)", async () => {
    answers({ ready: true, holds, waiting: true });
    expect(await reads.workspace.waitingForJoin()).toBe(true);
    answers({ ready: false, code: "join_in_progress" });
    expect(await reads.workspace.waitingForJoin()).toBe(true);
    answers(new ApiError(409, JSON.stringify({ error: "workspace_joining", detail: "this database is being filled from a snapshot" })));
    expect(await reads.workspace.waitingForJoin()).toBe(true);
  });

  it("does not wait where no join is offered, where the person already wrote, or when the answer is any other failure", async () => {
    answers({ ready: true, holds, waiting: false });
    expect(await reads.workspace.waitingForJoin()).toBe(false);
    answers({ ready: false, code: "join_not_empty", kind: "own_notes", holds: { ...holds, own_notes: 1 } });
    expect(await reads.workspace.waitingForJoin()).toBe(false);
    answers({ ready: false, code: "join_already_done", kind: null, holds });
    expect(await reads.workspace.waitingForJoin()).toBe(false);
    answers(new ApiError(500, "not json"));
    expect(await reads.workspace.waitingForJoin()).toBe(false);
    answers(new TypeError("Failed to fetch"));
    expect(await reads.workspace.waitingForJoin()).toBe(false);
  });
});
