// The save-timing world (helpers/saveWorld.ts) stands in for lib/localDb. A function the save path calls and the world
// does not have fails like refused storage, which the save path survives: the run goes on in a state no device is in
// (2026-12-23: the row of a waiting save was never rewritten, and its older text came back over the editor).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { world } from "../helpers/saveWorld";
import { SRC } from "./sources";

const SAVE_PATH = ["draftActions", "keptWrites", "noteWriter", "writePositions", "writeQueue", "writeRecovery"];

it("the save-timing world has every local-database function the save path imports", () => {
  const missing = SAVE_PATH.flatMap((file) => {
    const source = readFileSync(join(SRC, "lib/data", `${file}.ts`), "utf8");
    const names = /^import \{([^}]*)\} from "\.\.\/localDb";$/m.exec(source)?.[1];
    expect(names, `${file} no longer imports from ../localDb: take it off the list`).toBeDefined();
    return names!.split(",").map((name) => name.trim()).filter((name) => name && !name.startsWith("type ") && !(name in world.localDb))
      .map((name) => `${file}: ${name}`);
  });
  expect(missing).toEqual([]);
});
