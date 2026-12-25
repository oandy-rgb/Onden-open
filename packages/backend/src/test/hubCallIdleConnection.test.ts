// A device calls its centre, then works without a turn of the event loop for longer than the centre keeps an idle connection
// (applying a large pulled bundle on PGlite), then calls again. On a kept connection that the centre has closed meanwhile that
// call fails (EPIPE, "other side closed") and the exchange ends as `peer_unreachable`. Whether it does depends on the version of
// Node (22.24 and the desktop app's 24 do, 22.23.1 does not), so this asks for what holds on all: no call uses the connection
// of an earlier one.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { callHub } from "../services/hubCall.js";

describe("calls to the centre", () => {
  let server: Server;
  let url = "";
  beforeAll(async () => {
    server = createServer((req, res) => { req.resume().on("end", () => res.end(String(req.socket.remotePort))); });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((ok) => server.close(ok)));

  it("each go on a connection of their own", async () => {
    const connection = async (method: "GET" | "POST") =>
      (await callHub(url, "/api/peer/have", method === "POST" ? { method, credential: "c", json: { a: 1 } } : { method })).text();
    const used = [await connection("POST"), await connection("POST"), await connection("GET")];
    expect(new Set(used).size, `client ports of the three calls: ${used.join(", ")}`).toBe(used.length);
  });
});
