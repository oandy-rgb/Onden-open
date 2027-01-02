import { afterAll } from "vitest";

/** For a test file that sends engine A's typing by hand (ChangeSets): its rooms run engine A. A file about who may join, type and watch runs
 *  on both engines instead (helpers/engineTyping.ts). */
export function useEngineA(): void {
  const before = process.env.ONDEN_COLLAB_ENGINE;
  process.env.ONDEN_COLLAB_ENGINE = "ot";
  afterAll(() => { if (before === undefined) delete process.env.ONDEN_COLLAB_ENGINE; else process.env.ONDEN_COLLAB_ENGINE = before; });
}
