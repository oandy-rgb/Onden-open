// The boot reaches the board writer through a door with no board code behind it (lib/data/boardWriterDoor): what is asked
// before the writer is here loads it and runs in the order asked, and a writer that is here is called in the same turn.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SRC, sourceFiles } from "./guards/sources";

const calls: string[] = [];
let fetches = 0;
let failing = false;

/** A door of its own, with a stand-in for lib/boardWriter: loading it hands a writer to the door. */
async function door() {
  vi.resetModules();
  vi.doMock("../lib/boardWriter", async () => {
    fetches++;
    if (failing) { failing = false; throw new Error("Failed to fetch dynamically imported module"); }
    const { connectBoardWriter } = await import("../lib/data/boardWriterDoor");
    const note = (name: string) => (id?: string) => { calls.push(id ? `${name} ${id}` : name); return Promise.resolve(); };
    const boardWriter = { select: note("select"), place: note("place"), refreshOpenCanvas: note("refresh"), followList: () => { calls.push("follow"); } };
    connectBoardWriter(boardWriter as never);
    return { boardWriter };
  });
  return (await import("../lib/data/boardWriterDoor")).canvasWriterFor();
}

beforeEach(() => { calls.length = 0; fetches = 0; failing = false; });

describe("the board writer's door", () => {
  it("with no board asked for, reading the open board again loads nothing", async () => {
    await (await door()).refreshOpenCanvas();
    expect({ fetches, calls }).toEqual({ fetches: 0, calls: [] });
  });

  it("closing the board when none was asked for loads nothing, so an ordinary note opens without the board's code", async () => {
    failing = true;
    await (await door()).select(null);
    expect({ fetches, calls }).toEqual({ fetches: 0, calls: [] });
  });

  it("a board asked for while an earlier one still waits is selected after it, even if a screen brought the writer meanwhile", async () => {
    const writer = await door();
    const earlier = writer.select("old");
    await import("../lib/boardWriter");
    const later = writer.select("new");
    await Promise.all([earlier, later]);
    expect(calls).toEqual(["select old", "select new"]);
  });

  it("a board selected before the code arrived is selected first, then read again", async () => {
    const writer = await door();
    await Promise.all([writer.select("a"), writer.refreshOpenCanvas(), writer.place("a", "n")]);
    expect(calls).toEqual(["select a", "refresh", "place a"]);
    expect(fetches).toBe(1);
  });

  it("once the writer is here a call reaches it in the same turn", async () => {
    const writer = await door();
    await writer.select("a");
    calls.length = 0;
    void writer.select("b");
    writer.followList([]);
    expect(calls).toEqual(["select b", "follow"]);
  });

  it("a fetch that failed is tried again by the next call", async () => {
    failing = true;
    const writer = await door();
    await expect(writer.select("a")).rejects.toThrow();
    await writer.select("a");
    expect(calls).toEqual(["select a"]);
  });

  it("a method only the board's screens call says what to import when the writer is not here", async () => {
    const writer = await door();
    expect(() => writer.followList([])).toThrow(/lib\/boardWriter/);
  });

  it("every file that calls one of those methods imports the writer", () => {
    const callers = sourceFiles(".").filter((file) => /\bcanvasWriter\.(observeBoard|boardSnapshot|followList|reconcileTagBoard)\b/.test(readFileSync(file, "utf8"))
      && !file.startsWith(`${SRC}/lib/data/`));
    expect(callers.length).toBeGreaterThan(0);
    expect(callers.filter((file) => !/^import "[./]*lib\/boardWriter";$/m.test(readFileSync(file, "utf8")))).toEqual([]);
  });
});
