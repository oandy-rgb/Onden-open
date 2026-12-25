// The app's colours come out for every accent and paper, a paper too dark for a status colour to read on included.
// A call that does not end cannot be stopped by the test timeout (it never yields), so each runs under `vm`'s, which
// can. Seed from PROPS_SEED.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { APP_TOKEN_NAMES, appTokens } from "./palette.js";
import { PROPS_SEED } from "../../../scripts/lib/testSeed.mjs";

const within = <T>(call: () => T): T => runInNewContext("call()", { call }, { timeout: 5000 }) as T;

function anyColours(count: number): [string, string][] {
  let seed = PROPS_SEED >>> 0;
  const next = () => { seed = (seed * 1664525 + 1013904223) % 2 ** 32; return seed / 2 ** 32; };
  const hex = () => `#${[next(), next(), next()].map((v) => Math.floor(v * 256).toString(16).padStart(2, "0")).join("")}`;
  return Array.from({ length: count }, () => [hex(), hex()]);
}

describe("appTokens ends for every seed", () => {
  it.each([
    ["#9c3a48", "#000000"], ["#9c3a48", "#333333"], ["#2f6b4f", "#777777"], ["#45474b", "#1a2a6c"],
    ...anyColours(40),
  ])("accent %s on paper %s", (accent, paper) => {
    for (const mode of ["light", "dark"] as const) {
      const colours = within(() => appTokens(accent, paper, mode));
      for (const name of APP_TOKEN_NAMES) expect(colours[name], name).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});
