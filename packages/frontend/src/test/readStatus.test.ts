import { describe, expect, it } from "vitest";
import { readStatusOf } from "../lib/data/readStatus";
import type { TargetedWrite } from "../lib/pendingWriteTargets";

// The one place a read's status is decided: five states, and the writes that do not point at the value change nothing.

const write = (id: string): TargetedWrite => ({ method: "PATCH", path: `/api/nodes/${id}`, targets: [{ kind: "node", id }] });
type ReadFacts = Parameters<typeof readStatusOf>[0];
const facts = (extra: Partial<ReadFacts> = {}): ReadFacts => ({
  loaded: true, online: true, waiting: [], refused: [], affects: (w) => w.targets?.some((t) => t.id === "mine") ?? false, ...extra,
});

describe("readStatusOf", () => {
  it("is loading until the first read is back, whatever else is known", () => {
    expect(readStatusOf(facts({ loaded: false, waiting: [write("mine")], refused: [write("mine")] }))).toBe("loading");
  });
  it("is current with nothing unconfirmed", () => {
    expect(readStatusOf(facts())).toBe("current");
  });
  it("is pending while a write on it waits, and offline when it also cannot be sent", () => {
    expect(readStatusOf(facts({ waiting: [write("mine")] }))).toBe("pending");
    expect(readStatusOf(facts({ waiting: [write("mine")], online: false }))).toBe("offline");
  });
  it("is failed when a write on it was refused, even if another still waits", () => {
    expect(readStatusOf(facts({ refused: [write("mine")], waiting: [write("mine")] }))).toBe("failed");
  });
  it("ignores writes that point at something else (negative control)", () => {
    expect(readStatusOf(facts({ waiting: [write("other")], refused: [write("other")], online: false }))).toBe("current");
  });
  it("changes whose targets are not known (a device's changes not sent) hold every value back: pending, offline, and a refusal still outranks them", () => {
    expect(readStatusOf(facts({ waitingEverywhere: true }))).toBe("pending");
    expect(readStatusOf(facts({ waitingEverywhere: true, online: false }))).toBe("offline");
    expect(readStatusOf(facts({ waitingEverywhere: true, refused: [write("mine")] }))).toBe("failed");
    expect(readStatusOf(facts({ waitingEverywhere: false, waiting: [write("other")] }))).toBe("current");
  });
  it("offline alone, with nothing waiting, is still current: nothing is owed", () => {
    expect(readStatusOf(facts({ online: false }))).toBe("current");
  });
});
