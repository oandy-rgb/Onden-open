// A test that runs pages in helpers/tabWorld.ts mocks `api` with that file's `tabApi`, imported by the mock factory.
// A hand-written mock that imports inside the call leaves the request on its way while the world moves fake time,
// and the outcome then depends on how loaded the machine is (#2572).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const TESTS = join(import.meta.dirname, "..");

describe("tabWorld's api mock", () => {
  it("no test calls the world's server from its own mock of lib/api", () => {
    const offenders = (readdirSync(TESTS, { recursive: true }) as string[])
      .filter((file) => /\.test\.tsx?$/.test(file) && !file.startsWith("guards"))
      .filter((file) => /theWorld\.server\.request\(/.test(readFileSync(join(TESTS, file), "utf8")));
    expect(offenders, "use tabApi from test/helpers/tabWorld.ts in the vi.mock factory").toEqual([]);
  });
});
