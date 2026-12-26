import { describe, expect, it } from "vitest";
import { plainHttpWarning } from "../plainHttp.js";

describe("the boot warning about a plain-http address", () => {
  it("warns when people reach this server over http from another device, naming the address", () => {
    for (const url of ["http://notes.example.com", "http://192.168.1.20:8080", "http://100.64.0.7", "http://localhost.example.com"]) {
      expect(plainHttpWarning(url), url).toContain(new URL(url).host);
    }
  });

  it("says nothing for https, for this computer only, or for an address it cannot read", () => {
    for (const url of ["https://notes.example.com", "http://localhost", "http://localhost:4321", "http://127.0.0.1:8787", "http://[::1]", "", "not an address", undefined]) {
      expect(plainHttpWarning(url), String(url)).toBeNull();
    }
  });

  it("does not repeat a name or password written into the address", () => {
    expect(plainHttpWarning("http://someone:hunter2@notes.example.com/x?t=abc")).not.toMatch(/hunter2|someone|abc/);
  });
});
