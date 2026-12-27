import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../logger.js";

describe("format specifiers in logged text", () => {
  afterEach(() => vi.restoreAllMocks());

  it("a title with %s, %o or %c is written as typed, and swallows no field", () => {
    const written: string[] = [];
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, "write").mockImplementation((chunk) => { written.push(String(chunk)); return true; });
    }
    // Vitest replaces console: build a real one over the spied streams, as the server process has.
    const real = new (require("node:console").Console)(process.stdout, process.stderr);
    for (const name of ["log", "warn", "error"] as const) vi.spyOn(console, name).mockImplementation((...a) => real[name](...a));
    const log = createLogger({ level: "debug", format: "human" });
    log.info("t", "saved %s %o %c %d %%", { title: "%s%s%j" });
    log.error("t", "%s", { next: "kept" });
    const withoutTime = written.join("").replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /gm, "");
    expect(withoutTime).toBe("[t] saved %s %o %c %d %% title=%s%s%j\n[t] %s next=kept\n");
  });
});
