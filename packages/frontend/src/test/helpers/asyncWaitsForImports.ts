// A findBy／waitFor waits for the screen, not for the test runner to read the screen's code off disk. The first
// import() of a lazy part is a cold module load that on a busy machine (CI) takes longer than a findBy waits, so
// a test that left it to the first findBy failed now and then, whichever test ran first. Here every Testing Library
// wait (findBy, waitFor, user-event) starts its clock once the imports already under way have finished.
// Not covered: an import() that only starts during the wait (a lazy part inside a lazy part, or after data loads).
// Nor a delay inside a vi.mock factory: that is not an import under way, so the clock starts at once.
// So a test file needs no preload of its own for a part the screen asks for when it renders. The load still counts against
// the test's own time limit: a very heavy part (the editor) is worth loading in beforeAll.
// `/pure`: the main entry also registers the unmount after each test, and registered from setup.ts it would run after
// setup's own cleanup (hooks run last-registered first), emptying module state under screens still mounted.
import { configure, getConfig } from "@testing-library/react/pure";
import { vi } from "vitest";

const wrap = getConfig().asyncWrapper;
configure({
  // Inside the original wrapper: what renders while the imports finish is part of the wait, not an un-act()ed update.
  asyncWrapper: (callback) => wrap(async () => {
    await vi.dynamicImportSettled();
    return callback();
  }),
});
