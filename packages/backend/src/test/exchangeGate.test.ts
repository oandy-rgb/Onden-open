import { expect, it } from "vitest";
import { ExchangeGate } from "./helpers/peerProcesses.js";

const [have, pull, push] = ["/api/peer/have", "/api/peer/pull", "/api/peer/push"];

// Public CI 2026-12-23 (peerKillChaos, CHAOS_SEED=2100239370): the device's schedule began an exchange just as the test asked for its own.
it("the schedule's exchange that starts while the test asks does not take the test's place", async () => {
  const gate = new ExchangeGate();
  await gate.during(async () => {
    expect([have, pull, push].map((path) => gate.lets(path)), "the schedule's").toEqual([true, true, true]);
    expect([have, pull, push].map((path) => gate.lets(path)), "the test's, right after it").toEqual([true, true, true]);
  });
});

it("an exchange the test did not ask for is refused whole, also when the gate opens in its middle", async () => {
  const gate = new ExchangeGate();
  expect(gate.lets(have)).toBe(false);
  await gate.during(async () => { expect(gate.lets(pull)).toBe(false); });
  expect([have, pull, push].map((path) => gate.lets(path))).toEqual([false, false, false]);
  expect(gate.lets("/api/peer/snapshot"), "not a step of an exchange").toBe(true);
});
