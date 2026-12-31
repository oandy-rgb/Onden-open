// AI switched off (modules/ai): the info panel never lands on the AI tab, and
// the "ai" shell feature follows the workspace's module list. The census of every other entry
// point is moduleOffNoTrace.test.ts.
import { describe, expect, it } from "vitest";
import { initialInfoTab } from "../lib/infoPanel";
import { shellFeatureOnIn } from "../lib/shellFeatures";
import { moduleFilterFor, moduleStatusFor } from "../modules";


describe("AI off", () => {
  it("a saved AI pick is ignored: 「有關」 opens", () => {
    expect(initialInfoTab("ai", false)).toBe("related");
    expect(initialInfoTab("ai", true)).toBe("ai");
    expect(initialInfoTab(null, true)).toBe("related");
  });

  it("the ai feature is on only while the module list has it", () => {
    expect(shellFeatureOnIn(["tasks"], "ai")).toBe(false);
    expect(shellFeatureOnIn(["tasks", "ai"], "ai")).toBe(true);
    expect(moduleFilterFor(["tasks"])("ai")).toBe(false);
  });

  it("a new workspace asks before AI starts, and skills are not on without it", () => {
    const status = moduleStatusFor(["tasks"], ["ai"]);
    expect(status("ai")).toBe("ask");
    expect(status("skills")).toBe("off");
  });
});
