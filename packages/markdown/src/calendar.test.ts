// Calendar arithmetic the pickers and the workspace clock setting stand on.

import { describe, expect, it } from "vitest";
import { canonicalZoneName } from "./calendar.js";

describe("canonicalZoneName", () => {
  // The IANA renames (tzdata "backward"): a browser or server that still reports the old name must store the new one,
  // or the zone cannot be picked or saved under the name the database and the other side use.
  it.each([
    ["Asia/Calcutta", "Asia/Kolkata"], ["Asia/Katmandu", "Asia/Kathmandu"], ["Asia/Rangoon", "Asia/Yangon"], ["Asia/Saigon", "Asia/Ho_Chi_Minh"],
    ["Europe/Kiev", "Europe/Kyiv"], ["America/Buenos_Aires", "America/Argentina/Buenos_Aires"], ["America/Godthab", "America/Nuuk"],
    ["Atlantic/Faeroe", "Atlantic/Faroe"], ["America/Indianapolis", "America/Indiana/Indianapolis"],
    ["America/Louisville", "America/Kentucky/Louisville"], ["America/Cordoba", "America/Argentina/Cordoba"],
    ["America/Jujuy", "America/Argentina/Jujuy"], ["America/Mendoza", "America/Argentina/Mendoza"],
    ["America/Catamarca", "America/Argentina/Catamarca"], ["Pacific/Truk", "Pacific/Chuuk"], ["Pacific/Ponape", "Pacific/Pohnpei"],
    ["Pacific/Enderbury", "Pacific/Kanton"], ["Africa/Asmera", "Africa/Asmara"],
  ])("%s → %s", (old, modern) => {
    expect(canonicalZoneName(old)).toBe(modern);
    expect(canonicalZoneName(modern)).toBe(modern);
  });
  it("leaves any other name alone", () => {
    expect(canonicalZoneName("Asia/Taipei")).toBe("Asia/Taipei");
  });
});
