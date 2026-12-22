// The device's half of the attachment rail (services/mediaReplication.ts) against a centre that is a stub: what it
// writes, what it leaves alone, and what each count of the status promises. The centre's half is in
// peerPairing.integration.test.ts; both processes together are in peerExchangeTwoProcess.integration.test.ts.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const refs = vi.hoisted(() => ({ names: [] as string[] }));
vi.mock("../services/workspaceMedia.js", async (original) => ({ ...await original<typeof import("../services/workspaceMedia.js")>(), referencedMedia: async () => refs.names }));
const hub = vi.hoisted(() => ({ calls: [] as string[], handler: null as null | ((path: string, init: { method: string }) => Response) }));
vi.mock("../services/hubCall.js", () => ({ callHub: async (_url: string, path: string, init: { method: string }) => { hub.calls.push(`${init.method} ${path}`); return hub.handler!(path, init); } }));

const { diskMediaFiles, mediaFiles, useMediaFiles } = await import("../services/mediaFiles.js");
const { keepIfAbsent } = await import("../services/workspaceMedia.js");
const { mediaSyncStatus, noteMediaSyncFailure, syncMediaWithHub } = await import("../services/mediaReplication.js");

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const nameOf = () => `${randomBytes(16).toString("hex")}.png`;
const dir = mkdtempSync(join(tmpdir(), "onden-device-media-"));
useMediaFiles(diskMediaFiles(dir));
afterAll(() => { useMediaFiles(diskMediaFiles()); rmSync(dir, { recursive: true, force: true }); });

const entry = (name: string, bytes: Buffer) => ({ name, size: bytes.byteLength, sha256: sha(bytes) });
/** A centre that holds `held` and lacks the rest of what was asked; GET answers `held`'s bytes; PUT answers `put` (an error code, or stored). */
function centre(held: Map<string, Buffer>, put: string | null = null, corrupt = new Set<string>()) {
  hub.handler = (path, init) => {
    if (path.endsWith("/manifest")) return Response.json({ files: [...held].map(([name, bytes]) => entry(name, bytes)), missing: refs.names.filter((n) => !held.has(n)) });
    const name = path.split("/").pop()!;
    if (init.method === "PUT") return put ? Response.json({ error: put }, { status: 409 }) : Response.json({ stored: true });
    const bytes = held.get(name);
    return bytes ? new Response(new Uint8Array(corrupt.has(name) ? Buffer.from("garbled") : bytes)) : new Response("{}", { status: 404 });
  };
}

beforeEach(async () => { await mediaFiles().clear(); hub.calls = []; refs.names = []; });

describe("the device's attachment round", () => {
  it("copies a file the centre holds and the device lacks, both ways, and counts nothing pending", async () => {
    const down = nameOf(), up = nameOf();
    refs.names = [down, up];
    await mediaFiles().write(up, Buffer.from("device's"));
    centre(new Map([[down, Buffer.from("centre's")]]));
    expect(await syncMediaWithHub("ws1", "http://hub", "cred")).toMatchObject({ pending: 0, differing: 0, lastError: null });
    expect((await mediaFiles().read(down))!.toString()).toBe("centre's");
    expect(hub.calls).toContain(`PUT /api/peer/media/${up}`);
  });

  it("never replaces a stored file: the same name with other bytes on both sides is left alone, downloaded and uploaded by neither, and counted as differing", async () => {
    const name = nameOf();
    refs.names = [name];
    await mediaFiles().write(name, Buffer.from("the device's bytes"));
    centre(new Map([[name, Buffer.from("the centre's bytes")]]));
    expect(await syncMediaWithHub("ws1", "http://hub", "cred")).toMatchObject({ pending: 0, differing: 1 });
    expect((await mediaFiles().read(name))!.toString()).toBe("the device's bytes");
    expect(hub.calls.filter((c) => !c.includes("/manifest"))).toEqual([]);
    expect(mediaSyncStatus("ws1").differing).toBe(1);
    // asked again, the same answer and the same bytes: a retry changes nothing and says so
    expect(await syncMediaWithHub("ws1", "http://hub", "cred")).toMatchObject({ pending: 0, differing: 1 });
  });

  it("an upload the centre answers with media_differs is counted as differing, not retried as pending", async () => {
    const name = nameOf();
    refs.names = [name];
    await mediaFiles().write(name, Buffer.from("device"));
    centre(new Map(), "media_differs");
    expect(await syncMediaWithHub("ws1", "http://hub", "cred")).toMatchObject({ pending: 0, differing: 1 });
    expect((await mediaFiles().read(name))!.toString()).toBe("device");
  });

  it("one file that fails does not stop the others; a download that does not match its hash is not stored; the count is of the files that failed", async () => {
    const bad = nameOf(), good = nameOf();
    refs.names = [bad, good];
    centre(new Map([[bad, Buffer.from("fine at the centre")], [good, Buffer.from("also fine")]]), null, new Set([bad]));
    expect(await syncMediaWithHub("ws1", "http://hub", "cred")).toMatchObject({ pending: 1, differing: 0 });
    expect(await mediaFiles().read(bad)).toBeNull();
    expect((await mediaFiles().read(good))!.toString()).toBe("also fine");
  });

  it("a name neither side holds has nothing to copy: it is not pending for ever", async () => {
    refs.names = [nameOf()];
    centre(new Map());
    expect(await syncMediaWithHub("ws1", "http://hub", "cred")).toMatchObject({ pending: 0, differing: 0 });
  });

  it("a round that cannot list the files keeps the last counts and says why; another workspace's status is its own", async () => {
    refs.names = [nameOf()];
    centre(new Map());
    await syncMediaWithHub("ws1", "http://hub", "cred");
    hub.handler = () => new Response("{}", { status: 500 });
    await expect(syncMediaWithHub("ws1", "http://hub", "cred")).rejects.toThrow("media manifest 500");
    const { noteMediaSyncFailure } = await import("../services/mediaReplication.js");
    expect(noteMediaSyncFailure("ws1", new Error("media manifest 500"))).toMatchObject({ pending: 0, lastError: "media manifest 500" });
    expect(mediaSyncStatus("ws2")).toMatchObject({ pending: 0, differing: 0, lastError: null, checkedAt: null });
  });
});

describe("keepIfAbsent (the one place a copied file is written)", () => {
  it("stores when absent, answers same for equal bytes and differs for other bytes, and in both of the last two leaves the file as it was", async () => {
    const name = nameOf();
    expect(await keepIfAbsent(name, Buffer.from("one"))).toBe("stored");
    expect(await keepIfAbsent(name, Buffer.from("one"))).toBe("same");
    expect(await keepIfAbsent(name, Buffer.from("two"))).toBe("differs");
    expect((await mediaFiles().read(name))!.toString()).toBe("one");
  });

  it("two copies of one name arriving together: one is stored, the other finds it and differs", async () => {
    const name = nameOf();
    const answers = await Promise.all([keepIfAbsent(name, Buffer.from("first")), keepIfAbsent(name, Buffer.from("second"))]);
    expect([...answers].sort()).toEqual(["differs", "stored"]);
    expect((await mediaFiles().read(name))!.toString()).toBe(answers[0] === "stored" ? "first" : "second");
  });

  it("a round the centre refuses the way it refuses the notes stops at once and keeps the code, which the screen says as it says it for the notes; another failure keeps only its message", async () => {
    const name = nameOf();
    refs.names = [name];
    const failure = async (ws: string) => noteMediaSyncFailure(ws, await syncMediaWithHub(ws, "http://hub", "cred").then(() => null, (error: unknown) => error));
    hub.handler = () => Response.json({ error: "peer_assumption_members" }, { status: 409 });
    expect((await failure("refused-1")).lastError).toBe("peer_assumption_members");
    // a file refused after the manifest answered (a person came in between) is not counted pending: the round stops there
    hub.handler = (path) => path.endsWith("/manifest") ? Response.json({ files: [entry(name, Buffer.from("x"))], missing: [] }) : Response.json({ error: "peer_assumption_members" }, { status: 409 });
    expect((await failure("refused-2")).lastError).toBe("peer_assumption_members");
    // the same on the way up: it is a 409 like two different files under one name, and is not counted as that
    const up = nameOf();
    refs.names = [up];
    await mediaFiles().write(up, Buffer.from("device"));
    centre(new Map(), "peer_assumption_members");
    expect(await failure("refused-up")).toMatchObject({ lastError: "peer_assumption_members", differing: 0 });
    refs.names = [name];
    expect(await mediaFiles().read(name)).toBeNull();
    hub.handler = () => new Response("nope", { status: 502 });
    expect((await failure("refused-3")).lastError).toBe("media manifest 502");
  });
});
