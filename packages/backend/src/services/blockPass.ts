// What the passes that rewrite old notes share (blockIdMigration.ts, blockLinkRewrite.ts, functionWordRewrite.ts): the
// walk over the live notes a pass looks at, in a stable order, each handled on its own so one failure leaves the rest to
// go on; and what must move with a note a pass rewrites.

import { randomUUID } from "node:crypto";
import type { RawBuilder } from "kysely";
import { db } from "../dbKysely.js";

/** Which notes a pass looks at: every workspace (the system job), or one (tests, so a pass does not walk every note
 *  other test files left in the shared database). `step`: a host with one queue (the browser worker) runs each database
 *  step of the pass as its own turn, so a request waiting is served between two notes; left out, steps run straight. */
export type JobScope = { workspaceId?: string; step?: <T>(job: () => Promise<T>) => Promise<T> };

/** One database step of a pass, through the host's `step` when it gave one. */
export const inStep = <T>(scope: JobScope, job: () => Promise<T>): Promise<T> => (scope.step ? scope.step(job) : job());

/** Every live note `which` picks, handed to `each` with the pass's batch id; a throw goes to `failed` and the walk goes on. */
export async function walkNotes(
  scope: JobScope, which: RawBuilder<boolean>,
  each: (workspaceId: string, noteId: string, batch: string) => Promise<void>,
  failed: (workspaceId: string, noteId: string, error: unknown) => void,
): Promise<void> {
  const todo = await inStep(scope, () => db.selectFrom("content_nodes").select(["workspace_id", "id"])
    .where("node_type", "=", "content").where("deleted_at", "is", null).where(which)
    .$if(scope.workspaceId !== undefined, (qb) => qb.where("workspace_id", "=", scope.workspaceId!))
    .orderBy("workspace_id").orderBy("id").execute());
  const batch = randomUUID();
  for (const { workspace_id: workspaceId, id: noteId } of todo) {
    try {
      await inStep(scope, () => each(workspaceId, noteId, batch));
    } catch (error) {
      failed(workspaceId, noteId, error);
    }
  }
}

/** What must move with a note a pass rewrites, in the same transaction: asked before the write, and the answer (if
 *  any) run after it. The importer registers one (its "as imported" baseline); the core does not depend on it. */
type RewriteFollower = (workspaceId: string, noteId: string) => Promise<(() => Promise<void>) | null>;
let follower: RewriteFollower | null = null;
export function followSystemRewrites(next: RewriteFollower): void { follower = next; }
export const beforeSystemRewrite: RewriteFollower = async (workspaceId, noteId) => (await follower?.(workspaceId, noteId)) ?? null;
