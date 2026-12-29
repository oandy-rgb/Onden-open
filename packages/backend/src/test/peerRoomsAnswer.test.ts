// What a device remembers of "are the server's rooms open" (services/peerJoin.ts askServerRooms), asked after every exchange of a fake server over real
// HTTP. Only an answer about this device changes it: a proxy's 502 while the server restarts must not switch live editing off.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const link = vi.hoisted(() => ({ hubUrl: "", credential: "secret", workspaceId: "w", peerNode: "n", joined: true }));
vi.mock("../backgroundJobs.js", async (real) => ({ ...(await real<object>()), runOnHost: async () => link }));
vi.mock("../services/peerExchange.js", async (real) => ({ ...(await real<object>()), exchangeWithHub: async () => ({ done: true }) }));
vi.mock("../services/mediaReplication.js", async (real) => ({ ...(await real<object>()), syncMediaWithHub: async () => undefined }));
vi.mock("../services/deviceKind.js", async (real) => ({ ...(await real<object>()), deviceKind: () => "desktop" }));

type Answer = number | "silence";
let answer: Answer = 200;
const server = http.createServer((_req, res) => {
  if (answer === "silence") return;
  res.writeHead(answer).end();
});

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  link.hubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubEnv("ONDEN_REALTIME_COLLAB", "1");
  vi.stubEnv("ONDEN_PEER_COLLAB", "1");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});
// what was said is kept in the process's memory: a fresh device for each test
beforeEach(() => vi.resetModules());

async function device() {
  const { exchangeFromOwnPage } = await import("../services/peerJoin.js");
  const { roomsOffered } = await import("../services/deviceRooms.js");
  return async (next: Answer) => {
    answer = next;
    await exchangeFromOwnPage();
    return roomsOffered();
  };
}

/** The server, or something in front of it, failing for now. */
const FOR_NOW: Answer[] = [500, 502, 503, 504, 429, 408, "silence"];
/** An answer about this device: no such route (the switch is off), or a refusal. */
const CLOSED: Answer[] = [404, 401, 403];

describe("the server's rooms, as a device remembers them", () => {
  it.each(FOR_NOW)("open stays open while the server answers %s", async (failure) => {
    const exchange = await device();
    expect(await exchange(200)).toBe(true);
    expect(await exchange(failure)).toBe(true);
  });

  it.each(CLOSED)("open turns closed on %s", async (refusal) => {
    const exchange = await device();
    expect(await exchange(200)).toBe(true);
    expect(await exchange(refusal)).toBe(false);
  });

  it.each(FOR_NOW)("closed stays closed while the server answers %s", async (failure) => {
    const exchange = await device();
    expect(await exchange(404)).toBe(false);
    expect(await exchange(failure)).toBe(false);
  });

  it.each(FOR_NOW)("never heard: %s counts as closed", async (failure) => {
    const exchange = await device();
    expect(await exchange(failure)).toBe(false);
  });
});
