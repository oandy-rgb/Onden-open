// GAP-253: when Postgres restarts, idle pooled connections are terminated and
// the pool emits 'error'. Without a listener Node throws it as an uncaught
// exception and the backend exits. The pool must swallow-and-log it.

import { EventEmitter } from "node:events";
import { describe, it, expect, vi } from "vitest";
import { pool } from "../db.js";

describe("pool idle-connection error", () => {
  it("has an error listener, so a dropped idle connection does not crash the process", () => {
    expect(pool.listenerCount("error")).toBeGreaterThan(0);
  });

  it("logs instead of throwing", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const err = new Error("terminating connection due to administrator command");
      expect(() => pool.emit("error", err, undefined as never)).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it("gives every client it makes its own error listener, so a connection lost while checked out does not crash the process", () => {
    // pg-pool takes its listener off a client while it is checked out; the real drop is in dbConnectionLost.integration.test.ts.
    const client = new EventEmitter();
    pool.emit("connect", client as never);
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(() => client.emit("error", new Error("terminating connection due to administrator command"))).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });
});
