// @ts-nocheck
// Snapshot of src/lib/moduleState.ts as released (npm run capture:client-writes); not type-checked here.
// The one place that knows which module-level state exists and how to empty it.
//
// A file that keeps state at the top of its module (a store, a Map of what was read, a "latest request" slot) registers
// how that state is emptied and what it belongs to. Two callers use the list instead of each knowing every module:
//   • every test, afterwards (src/test/setup.ts): no test depends on what an earlier one left in memory;
//   • losing access to the workspace (lib/data/syncEngine forgetWorkspace): what belongs to the workspace goes with the data.
// Signing out and switching account still reload the page, which empties everything; this list does not replace that.
//
// What a registration says (`scope`), from the narrowest owner to the widest:
//   "workspace"  tied to this workspace's content (its notes, spaces, conflicts); emptied when access to it ends
//   "account"    tied to the signed-in person (their synced preferences); emptied when the account changes without a reload
//   "ui"         this page's screen state (a pane, a caret, a scroll position); never emptied by access or account changes
//   "page"       lives until the page reloads and production never empties it (the sync engine's timers, the write queue's
//                chains); registered only so a test starts from nothing
// `clearModuleState("workspace")` empties "workspace"; `("account")` empties "workspace" and "account"; `("all")` empties
// every scope, which is what a test wants.
//
// Only modules that are loaded have registered: a test that never imports a module pays nothing for it, and the
// registry imports no app module (setup.ts must not load one ahead of a test's vi.mock).
//
// Example, at the top of a store file:
//   registerModuleState({ name: "splitView", scope: "ui", clear: () => { state = initial; drag = null; } });

type ModuleStateScope = "workspace" | "account" | "ui" | "page";
type ModuleStateClearLevel = "workspace" | "account" | "all";

type ModuleStateRegistration = {
  /** Who owns the state, unique across the app; registering the same name again replaces the earlier entry (a reloaded module). */
  name: string;
  scope: ModuleStateScope;
  /** Empty the state and tell its listeners; safe to call when the state is already empty. Its synchronous part runs
   *  inside the `clearModuleState` call; a returned promise (a timer chain that must settle first) is awaited by it. */
  clear: () => void | Promise<void>;
};

type ModuleStateFailure = { name: string; error: unknown };

const registrations = new Map<string, ModuleStateRegistration>();

const CLEARED_BY: Record<ModuleStateClearLevel, readonly ModuleStateScope[]> = {
  workspace: ["workspace"],
  account: ["workspace", "account"],
  all: ["workspace", "account", "ui", "page"],
};

export function registerModuleState(registration: ModuleStateRegistration): void {
  registrations.set(registration.name, registration);
}

/** Run the clear function of every registration the level covers, all started before the call returns. One that throws
 *  or rejects does not stop the others; the failures come back (after the asynchronous ones settled) for the caller to
 *  report: a test fails on any, the app logs them. A caller that needs no answer may ignore the promise. */
export async function clearModuleState(level: ModuleStateClearLevel): Promise<ModuleStateFailure[]> {
  const covered = CLEARED_BY[level];
  const failures: ModuleStateFailure[] = [];
  const pending: Array<Promise<void>> = [];
  for (const registration of [...registrations.values()]) {
    if (!covered.includes(registration.scope)) continue;
    try {
      const done = registration.clear();
      if (done) pending.push(done.catch((error: unknown) => { failures.push({ name: registration.name, error }); }));
    } catch (error) { failures.push({ name: registration.name, error }); }
  }
  await Promise.all(pending);
  return failures;
}
