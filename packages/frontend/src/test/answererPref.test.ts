import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindAccountStorage } from "../lib/accountStorage";
import type { HandOptions, HandRole } from "../lib/handToAi";

// The rules under 「誰來回答」's memory (components/infoAi/answererPref), without React. The account's saved value is a Map.
const server = new Map<string, unknown>();
vi.mock("../lib/data", () => ({
  reads: { people: { myPref: async (key: string) => ({ value: server.get(key) ?? null }) } },
  accountPrefWriter: { save: async (key: string, body: { value: unknown }) => { server.set(key, body.value); } },
}));
const { answererPref, isGone, pickIn, spaceKeyOf, withPick } = await import("../components/infoAi/answererPref");

const S1 = "5a1f0c2e-0000-4000-8000-0000000000a1";
const S2 = "5a1f0c2e-0000-4000-8000-0000000000a2";
const R1 = "7e000000-0000-4000-8000-000000000001";
const R2 = "7e000000-0000-4000-8000-000000000002";
const role = (id: string, extra: Partial<HandRole> = {}): HandRole => ({
  actor_id: id, handle: id, name: id, default_runtime: "api", reason: null, model_name: null,
  runtimes: [{ kind: "api", available: true }, { kind: "mcp", available: true }], ...extra,
});
const options = (...roles: HandRole[]): HandOptions => ({ can_hand_off: true, roles });
const NOW = 10_000_000;

describe("one choice per space", () => {
  it("sets, replaces and forgets a space's choice without touching another space's", () => {
    const one = withPick(null, S1, { roleId: R2, runtime: "mcp" }, NOW);
    expect(pickIn(one, S1)).toEqual({ roleId: R2, runtime: "mcp" });
    const two = withPick(one, S2, { roleId: R1 }, NOW);
    expect(pickIn(two, S1)).toEqual({ roleId: R2, runtime: "mcp" });
    expect(pickIn(two, S2)).toEqual({ roleId: R1 });
    expect(pickIn(two, "5a1f0c2e-0000-4000-8000-0000000000a3")).toEqual({}); // never chosen there
    const forgotten = withPick(two, S1, {}, NOW);
    expect(pickIn(forgotten, S1)).toEqual({}); // forgotten, leaving a dated mark
    expect(forgotten?.[S1]).toEqual({ roleId: null, at: NOW + 1 });
    expect(pickIn(forgotten, S2)).toEqual({ roleId: R1 });
    expect(withPick(null, S1, {}, NOW)).toBeNull(); // nothing to forget: nothing written
  });

  it("every change is later than the one it replaces, even when the clock has not moved", () => {
    const first = withPick(null, S1, { roleId: R1 }, NOW)!;
    const second = withPick(first, S1, { roleId: R2 }, NOW)!;
    expect(second[S1]!.at).toBeGreaterThan(first[S1]!.at);
  });

  it("keeps at most 200 entries, the oldest going first, and drops forgotten marks after a month", () => {
    const uuid = (i: number) => `5a1f0c2e-0000-4000-8000-${String(i).padStart(12, "0")}`;
    let picks = null as ReturnType<typeof withPick>;
    for (let i = 0; i < 205; i++) picks = withPick(picks, uuid(i), { roleId: R1 }, NOW + i);
    expect(Object.keys(picks!)).toHaveLength(200);
    expect(pickIn(picks, uuid(0))).toEqual({});
    expect(pickIn(picks, uuid(204))).toEqual({ roleId: R1 });
    const marked = withPick(withPick(null, S1, { roleId: R1 }, NOW), S1, {}, NOW)!;
    expect(Object.keys(withPick(marked, S2, { roleId: R2 }, NOW + 31 * 24 * 3600 * 1000)!)).toEqual([S2]);
  });

  it("a note outside any space has a key of its own", () => {
    expect(spaceKeyOf(S1)).toBe(S1);
    expect(spaceKeyOf(null)).toBe(spaceKeyOf(undefined));
    expect(spaceKeyOf(null)).not.toBe(S1);
  });
});

describe("only an AI the note's list no longer has is gone", () => {
  it("gone: not in a list that has others", () => {
    expect(isGone(options(role(R1)), { roleId: R2 })).toBe(true);
  });

  it("not gone: listed but unable to answer now (switched off, no way to run, not allowed, not the owner's)", () => {
    for (const reason of ["disabled", "agent_cannot_write", "not_agents_owner"] as const) {
      expect(isGone(options(role(R1), role(R2, { reason })), { roleId: R2 }), reason).toBe(false);
    }
    const noWay = role(R2, { runtimes: [{ kind: "api", available: false, unavailable_reason: "cap_reached" }, { kind: "mcp", available: false }] });
    expect(isGone(options(role(R1), noWay), { roleId: R2, runtime: "mcp" })).toBe(false);
  });

  it("not gone: an empty list says nothing, and nothing chosen has nothing to be gone", () => {
    expect(isGone(options(), { roleId: R2 })).toBe(false);
    expect(isGone(options(role(R1)), {})).toBe(false);
  });
});

describe("saved entry by entry (merge)", () => {
  beforeEach(() => {
    localStorage.clear();
    server.clear();
    bindAccountStorage("me", "https://onden.test");
    answererPref.store.forget();
  });
  const savedValue = () => server.get("aiAnswerer") as Record<string, { roleId: string | null; at: number }>;

  it("a choice here keeps what another device saved for another space", async () => {
    server.set("aiAnswerer", { [S2]: { roleId: R2, at: 5000 } });
    answererPref.store.save(withPick(null, S1, { roleId: R1 }, 6000));
    await answererPref.store.sync();
    expect(savedValue()[S1]?.roleId).toBe(R1);
    expect(savedValue()[S2]?.roleId).toBe(R2);
    expect(pickIn(answererPref.store.get().value, S2)).toEqual({ roleId: R2 }); // and takes it in here
  });

  it("for one space the later choice wins, whichever device saves last", async () => {
    server.set("aiAnswerer", { [S1]: { roleId: R2, at: 9000 } });
    answererPref.store.save(withPick(null, S1, { roleId: R1 }, 6000)); // older than the account's
    await answererPref.store.sync();
    expect(savedValue()[S1]?.roleId).toBe(R2);
    answererPref.store.save(withPick(answererPref.store.get().value, S1, { roleId: R1 }, 20_000)); // later
    await answererPref.store.sync();
    expect(savedValue()[S1]?.roleId).toBe(R1);
  });

  it("a forgotten choice is not brought back by an older copy, and does not wipe a later choice", async () => {
    const t = Date.now(); // a forgotten mark is only kept for a month: use real times
    server.set("aiAnswerer", { [S1]: { roleId: R2, at: t - 3000 } });
    answererPref.store.save(withPick({ [S1]: { roleId: R2, at: t - 3000 } }, S1, {}, t - 2000)); // forgotten after that
    await answererPref.store.sync();
    expect(savedValue()[S1]).toMatchObject({ roleId: null });
    expect(pickIn(answererPref.store.get().value, S1)).toEqual({});
    server.set("aiAnswerer", { [S1]: { roleId: R1, at: t + 60_000 } }); // chosen again, later, on another device
    answererPref.store.save(withPick({ [S1]: { roleId: null, at: t - 2000 } }, S2, { roleId: R2 }, t));
    await answererPref.store.sync();
    expect(savedValue()[S1]?.roleId).toBe(R1);
    expect(savedValue()[S2]?.roleId).toBe(R2);
  });
});

describe("merge is a proper merge: order does not matter, and a fast clock does not win for good", () => {
  beforeEach(() => {
    localStorage.clear();
    server.clear();
    bindAccountStorage("me", "https://onden.test");
    answererPref.store.forget();
  });
  type Map_ = Record<string, { roleId: string | null; runtime?: string; at: number }>;
  /** What the account holds after `mine` is saved over `theirs`: the pref's own merge, run through its store. */
  async function merged(theirs: Map_, mine: Map_): Promise<Map_> {
    server.clear(); localStorage.clear(); answererPref.store.forget();
    server.set("aiAnswerer", theirs);
    answererPref.store.save(mine as never);
    await answererPref.store.sync();
    return server.get("aiAnswerer") as Map_;
  }
  const T = Date.now();
  const SPACES = [S1, S2, "5a1f0c2e-0000-4000-8000-0000000000a3"];
  const ROLES = [R1, R2, null];
  /** A small deterministic generator: a map over three spaces whose times collide on purpose. */
  const gen = (seed: number): Map_ => {
    let x = seed * 2654435761 % 2 ** 32;
    const next = (n: number) => { x = (x * 1664525 + 1013904223) % 2 ** 32; return x % n; };
    const out: Map_ = {};
    for (const space of SPACES) {
      if (next(3) === 0) continue;
      const roleId = ROLES[next(3)]!;
      out[space] = roleId === null ? { roleId, at: T - next(3) * 1000 } : next(2) ? { roleId, runtime: next(2) ? "api" : "mcp", at: T - next(3) * 1000 } : { roleId, at: T - next(3) * 1000 };
    }
    return out;
  };
  const norm = (m: Map_) => JSON.stringify(Object.keys(m).sort().map((k) => [k, m[k]]));

  it("merging in either order gives the same result, also when two entries carry the same time", async () => {
    for (let i = 1; i <= 60; i++) {
      const a = gen(i), b = gen(i + 1000);
      expect(norm(await merged(a, b)), `case ${i}`).toBe(norm(await merged(b, a)));
    }
  });

  it("merging is associative and merging the same thing again changes nothing", async () => {
    for (let i = 1; i <= 40; i++) {
      const a = gen(i), b = gen(i + 500), c = gen(i + 900);
      expect(norm(await merged(await merged(a, b), c)), `assoc ${i}`).toBe(norm(await merged(a, await merged(b, c))));
      const ab = await merged(a, b);
      expect(norm(await merged(ab, ab)), `idempotent ${i}`).toBe(norm(ab));
    }
  });

  it("a time far in the future (a fast clock) is taken as now, so a later choice here still wins", async () => {
    server.set("aiAnswerer", { [S1]: { roleId: R2, at: T + 3600_000 } });
    answererPref.store.save(withPick(null, S1, { roleId: R1 }, Date.now() + 1000));
    await answererPref.store.sync();
    const saved = (server.get("aiAnswerer") as Map_)[S1]!;
    expect(saved.roleId).toBe(R1);
    expect(saved.at).toBeLessThan(Date.now() + 10 * 60_000);
  });

  it("a few minutes ahead (clocks that differ a little) is kept as it is", async () => {
    const theirs = { [S1]: { roleId: R2, at: T + 2 * 60_000 } };
    const out = await merged(theirs, { [S2]: { roleId: R1, at: T } });
    expect(out[S1]).toEqual(theirs[S1]);
  });
});

