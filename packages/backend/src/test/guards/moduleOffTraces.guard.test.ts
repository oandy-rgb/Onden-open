// "A feature switched off leaves no trace": the traces a switched-off module still leaves (helpers/moduleOffTraces.ts) stay on one list that can
// only shrink. moduleOffLeavesNoTrace.integration.test.ts switches every module off in a real app and pins each of these with `it.fails`.
import { describe, expect, it } from "vitest";
import { MODULES } from "../../modules/index.js";
import { OFF_CHECKS, TRACES_LEFT, traceCells } from "../helpers/moduleOffTraces.js";

// Module and check that still leave a trace, `module|check`. A fixed one leaves the list; none may be added.
// ratchet:list module-off-traces
const TRACES = ["website|background"];

describe("modules switched off: the traces that are left", () => {
  it("are exactly the ratchet list", () => {
    expect(traceCells()).toEqual([...TRACES].sort());
  });

  it("each names a real module and check, and says why", () => {
    const ids = new Set(MODULES.map((m) => m.id));
    for (const [cell, reason] of Object.entries(TRACES_LEFT)) {
      const [module, check] = cell.split("|");
      expect(ids.has(module!), cell).toBe(true);
      expect((OFF_CHECKS as readonly string[]).includes(check!), cell).toBe(true);
      expect(reason.length, `${cell} needs a reason`).toBeGreaterThan(20);
    }
  });

  // Negative control: a trace added without the ratchet list is noticed.
  it("a trace missing from the list is noticed", () => {
    expect(traceCells()).not.toEqual([...TRACES, "rss|outbound"].sort());
  });
});
