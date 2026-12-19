// "A feature switched off leaves no trace" (docs/decisions/no-feature-freeze.md): the checks moduleOffLeavesNoTrace.integration.test.ts runs for
// every module the owner can switch off, and the cells where a module still leaves a trace. The one list; the guard
// (guards/moduleOffTraces.guard.test.ts) holds it to a ratchet list, so it only shrinks.
//
//   writes        a write to the module's routes answers 409 module_not_imported (reads stay open on purpose: removing a module keeps its data)
//   offered       what feeds navigation, menus and commands stops offering it: the workspace's module list (bootstrap) and the agent tools
//   background    what the module does in the background (its scheduler, its outbox intents) does nothing for this workspace
//   outbound      no request leaves the server for it: fetch is stubbed and must stay at zero calls

export const OFF_CHECKS = ["writes", "offered", "background", "outbound"] as const;
export type OffCheck = (typeof OFF_CHECKS)[number];

/** `module|check` → why this module still leaves that trace. Each is pinned by an `it.fails` in the integration test. */
export const TRACES_LEFT: Record<string, string> = {
  "website|background": "taking a note off the site still files a re-push when the website is off (nodeHooksWhenOff: a takedown must never depend on the switch)",
};

export const traceCells = (): string[] => Object.keys(TRACES_LEFT).sort();
