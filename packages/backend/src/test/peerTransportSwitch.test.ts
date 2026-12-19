// The one meaning of ONDEN_PEER_TRANSPORT (services/peerTransportSwitch.ts; the owner's decision of 2026-12-19): on unless explicitly switched off. No database.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PEER_TRANSPORT_OFF, peerTransportOn } from "../services/peerTransportSwitch.js";

const was = process.env.ONDEN_PEER_TRANSPORT;
afterEach(() => { if (was === undefined) delete process.env.ONDEN_PEER_TRANSPORT; else process.env.ONDEN_PEER_TRANSPORT = was; });
const withValue = (value: string | undefined) => { if (value === undefined) delete process.env.ONDEN_PEER_TRANSPORT; else process.env.ONDEN_PEER_TRANSPORT = value; return peerTransportOn(); };

describe("peerTransportOn: on unless explicitly switched off", () => {
  it("unset is on", () => expect(withValue(undefined)).toBe(true));
  it("empty (what compose passes when .env has no value) is on", () => { expect(withValue("")).toBe(true); expect(withValue("  ")).toBe(true); });
  it('"1" is on', () => expect(withValue("1")).toBe(true));
  it("the explicit off values switch it off, whatever their case and spaces", () => {
    for (const value of ["0", "off", "OFF", " Off ", " 0 "]) expect(withValue(value), JSON.stringify(value)).toBe(false);
  });
  it("any other word is on: a typo does not switch a feature off by accident, and the docs list the two off values", () => {
    for (const value of ["no", "false", "of", "2"]) expect(withValue(value), value).toBe(true);
  });
  it("the value the code writes to switch it off is one of them", () => {
    expect(PEER_TRANSPORT_OFF).toBe("0");
    expect(withValue(PEER_TRANSPORT_OFF)).toBe(false);
  });
  it("the readers that cannot import the switch (desktop shell, browser build) mirror the same two off values", () => {
    const repo = join(import.meta.dirname, "../../../..");
    for (const file of ["packages/desktop/src/backendProcess.mjs", "scripts/build-browser.mjs"]) {
      expect(readFileSync(join(repo, file), "utf8"), file).toContain('["0", "off"].includes((process.env.ONDEN_PEER_TRANSPORT ?? "").trim().toLowerCase())');
    }
  });
});
