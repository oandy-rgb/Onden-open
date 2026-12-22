import { describe, expect, it } from "vitest";
import { MODULES, loadModuleDeclarations } from "../modules";

describe("a library module's confirmation text", () => {
  it("every module in the library has a manifest.ts beside its registration", async () => {
    const { moduleDeclaration } = await loadModuleDeclarations();
    expect(MODULES.filter((m) => !moduleDeclaration(m.id)).map((m) => m.id)).toEqual([]);
  });
});
