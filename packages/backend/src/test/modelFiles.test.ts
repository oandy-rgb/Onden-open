// Downloading a model's files (services/modelFiles.ts): a folder that is there is whole and checked, a failed or
// interrupted attempt leaves nothing behind, and starting again works. The source is a fake fetch; nothing is downloaded.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discardIfDamaged, downloadModel, modelDownload, modelInstalled, type ModelPackage } from "../services/modelFiles.js";

/** What closing the database runs (dbClose.ts). */
const closing = vi.hoisted(() => ({ drain: async () => {} }));
vi.mock("../dbClose.js", () => ({
  onBeforePoolEnd: (_name: string, job: { drain: () => Promise<void> }) => { closing.drain = job.drain; return () => {}; },
}));

/** A disk that can write zeros instead of what it was given (`damage`: the file's name), and says what it synced. */
const disk = vi.hoisted(() => ({ damage: "", onSync: (_path: string) => {} }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const path = String(args[0]);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { disk.onSync(path); await sync(); };
      if (disk.damage && path.endsWith(disk.damage)) {
        const writeFile = handle.writeFile.bind(handle);
        const write = handle.write.bind(handle);
        handle.writeFile = async (data: unknown) => writeFile(Buffer.alloc((data as Uint8Array).length));
        handle.write = (async (data: Uint8Array) => write(Buffer.alloc(data.length))) as typeof handle.write;
      }
      return handle;
    },
  };
});

const bytes = (text: string) => new TextEncoder().encode(text);
const file = (path: string, text: string) => ({ path, bytes: bytes(text).length, sha256: createHash("sha256").update(text).digest("hex") });
const CONFIG = '{"a":1}';
const WEIGHTS = "weights".repeat(100);
const PKG: ModelPackage = { folder: "model-abc", baseUrl: "https://models.invalid/m/resolve/abc", files: [file("config.json", CONFIG), file("onnx/model.onnx", WEIGHTS)] };
const TOTAL = CONFIG.length + WEIGHTS.length;

let root = "";
let asked: string[] = [];
/** What the fake source sends for each path; a function can break the stream. */
let source: Record<string, string | (() => Response)> = {};
const good = () => ({ "config.json": CONFIG, "onnx/model.onnx": WEIGHTS });
let installed = 0;
const start = () => downloadModel(root, PKG, async () => { installed++; });
const cutOff = () => new Response(new ReadableStream({
  start(c) { c.enqueue(bytes(WEIGHTS.slice(0, 40))); },
  pull(c) { c.error(new Error("connection lost")); },
}));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "onden-model-"));
  asked = [];
  installed = 0;
  source = good();
  disk.damage = "";
  disk.onSync = () => {};
  vi.stubGlobal("fetch", async (input: unknown) => {
    const url = String(input);
    asked.push(url);
    const answer = source[url.slice(`${PKG.baseUrl}/`.length)];
    if (answer === undefined) return new Response("no", { status: 404 });
    return typeof answer === "function" ? answer() : new Response(answer);
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

describe("downloading a model", () => {
  it("fetches only the pinned addresses and puts the whole folder in place", async () => {
    expect(await modelDownload(root, PKG)).toEqual({ state: "absent", received: 0, total: TOTAL });
    await start();
    expect(asked).toEqual([`${PKG.baseUrl}/config.json`, `${PKG.baseUrl}/onnx/model.onnx`]);
    expect(await readFile(join(root, "model-abc/onnx/model.onnx"), "utf8")).toBe(WEIGHTS);
    expect(await readdir(root)).toEqual(["model-abc"]);
    expect(await modelDownload(root, PKG)).toEqual({ state: "ready", received: TOTAL, total: TOTAL });
    expect(installed).toBe(1);
    await start(); // already there: nothing is fetched again
    expect(asked).toHaveLength(2);
  });

  it("says how far it has got while it runs, and a second click joins the same download", async () => {
    let release = () => {};
    source["onnx/model.onnx"] = () => new Response(new ReadableStream({
      start(c) { release = () => { c.enqueue(bytes(WEIGHTS)); c.close(); }; },
    }));
    const first = start();
    await expect.poll(() => asked.length).toBe(2);
    expect(await modelDownload(root, PKG)).toEqual({ state: "downloading", received: CONFIG.length, total: TOTAL });
    expect(await modelInstalled(root, PKG)).toBe(false); // nothing under the real name yet
    expect(start()).toBe(first);
    release();
    await first;
    expect(asked).toHaveLength(2);
    expect((await modelDownload(root, PKG)).state).toBe("ready");
  });

  it.each([
    ["a file whose hash is wrong", { "onnx/model.onnx": "W".repeat(WEIGHTS.length) }],
    ["a file that is too short", { "onnx/model.onnx": "weights" }],
    ["a file that is too long", { "onnx/model.onnx": `${WEIGHTS}!` }],
    ["a refusal from the source", { "onnx/model.onnx": () => new Response("no", { status: 500 }) }],
    ["a connection cut half way", { "onnx/model.onnx": cutOff }],
  ])("keeps nothing of %s, and trying again works", async (_name, broken) => {
    source = { ...good(), ...broken };
    await start();
    expect(await modelDownload(root, PKG)).toEqual({ state: "failed", received: 0, total: TOTAL });
    expect(await readdir(root)).toEqual([]);
    expect(installed).toBe(0);
    source = good();
    await start();
    expect((await modelDownload(root, PKG)).state).toBe("ready");
    expect(installed).toBe(1);
  });

  const refused = () => { throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND") }); };
  it.each([
    ["no network", refused, "no_network"],
    ["a connection cut half way", () => new Response(new ReadableStream({ pull(c) { c.error(new TypeError("terminated", { cause: new Error("other side closed") })); } })), "no_network"],
    ["a full disk", () => { throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); }, "disk_full"],
    ["a refusal from the source", () => new Response("no", { status: 500 }), undefined],
  ])("says why it failed: %s", async (_name, broken, reason) => {
    source = { ...good(), "onnx/model.onnx": broken };
    await start();
    expect((await modelDownload(root, PKG)).reason).toBe(reason);
    source = good();
    await start();
    expect((await modelDownload(root, PKG)).reason).toBeUndefined();
  });

  it("is stopped when the database closes, leaving nothing and running nothing after", async () => {
    let send = () => {};
    source["onnx/model.onnx"] = () => new Response(new ReadableStream({ start(c) { send = () => { c.enqueue(bytes(WEIGHTS)); c.close(); }; } }));
    const running = start();
    await expect.poll(() => asked.length).toBe(2);
    const stopping = closing.drain();
    send();
    await stopping;
    await running;
    expect(await readdir(root)).toEqual([]);
    expect(installed).toBe(0);
  });

  it("clears what a stopped server left half written, but not what is being written now", async () => {
    const old = new Date(Date.now() - 3_600_000);
    for (const name of ["model-abc.partial-dead", "model-abc.partial-live"]) {
      await mkdir(join(root, name, "onnx"), { recursive: true });
      await writeFile(join(root, name, "onnx/model.onnx"), "half");
    }
    for (const path of ["onnx/model.onnx", "onnx", "."]) await utimes(join(root, "model-abc.partial-dead", path), old, old);
    expect((await modelDownload(root, PKG)).state).toBe("absent");
    await start();
    expect((await readdir(root)).sort()).toEqual(["model-abc", "model-abc.partial-live"]);
  });

  it("two processes downloading at once do not write into each other's files", async () => {
    vi.resetModules();
    const ours = closing.drain;
    const other = await import("../services/modelFiles.js"); // its own memory, as another process has
    closing.drain = ours; // the other one registered itself over it
    let release = () => {};
    let held = false;
    source["onnx/model.onnx"] = () => {
      if (held) return new Response(WEIGHTS); // the second process gets it at once
      held = true;
      return new Response(new ReadableStream({
        start(c) { c.enqueue(bytes(WEIGHTS.slice(0, 350))); release = () => { c.enqueue(bytes(WEIGHTS.slice(350))); c.close(); }; },
      }));
    };
    const first = start();
    await expect.poll(async () => asked.length).toBe(2);
    await other.downloadModel(root, PKG, async () => { installed++; });
    release();
    await first;
    expect(await readFile(join(root, "model-abc/onnx/model.onnx"), "utf8")).toBe(WEIGHTS);
    expect(await readdir(root)).toEqual(["model-abc"]);
    expect(installed).toBe(2);
  });

  it("checks what the disk holds, after it has been synced there", async () => {
    const synced: string[] = [];
    disk.damage = "model.onnx";
    disk.onSync = (path) => synced.push(path.split("/").at(-1)!);
    await start();
    expect((await modelDownload(root, PKG)).state).toBe("failed");
    expect(await readdir(root)).toEqual([]);
    expect(synced).toEqual(["config.json", "model.onnx"]);
  });

  it("a damaged folder is taken away and reads as not downloaded; a whole one stays", async () => {
    await start();
    await discardIfDamaged(root, PKG);
    expect((await modelDownload(root, PKG)).state).toBe("ready");
    await writeFile(join(root, "model-abc/onnx/model.onnx"), Buffer.alloc(WEIGHTS.length)); // the right size, all zeros
    await discardIfDamaged(root, PKG);
    expect(await modelDownload(root, PKG)).toEqual({ state: "absent", received: 0, total: TOTAL });
    expect(await readdir(root)).toEqual([]);
    await start();
    expect((await modelDownload(root, PKG)).state).toBe("ready");
  });

  it.each([
    ["https://us.aws.cdn.hf.co/x", true],
    ["/api/resolve-cache/x", true],
    ["https://cdn-lfs.huggingface.co/x", true],
    ["http://us.aws.cdn.hf.co/x", false],
    ["https://evil.invalid/x", false],
    ["https://hf.co.evil.invalid/x", false],
    ["https://evilhf.co/x", false],
    ["https://169.254.169.254/x", false],
    ["https://us.aws.cdn.hf.co:8443/x", false],
    ["https://huggingface.co:22/x", false],
    ["https://huggingface.co:443/x", true], // the protocol's own port
  ])("a redirect to %s is followed: %s", async (to, followed) => {
    const pkg = { ...PKG, baseUrl: "https://huggingface.co/m/resolve/abc", files: [file("config.json", CONFIG)] };
    const target = new URL(to, pkg.baseUrl).href;
    vi.stubGlobal("fetch", async (input: unknown, init?: { redirect?: string }) => {
      asked.push(String(input));
      if (String(input) === target) return new Response(CONFIG);
      const moved = new Response(null, { status: 302, headers: { location: to } });
      return init?.redirect === "manual" ? moved : new Response(CONFIG); // fetch follows by itself unless told not to
    });
    await downloadModel(root, pkg, async () => {});
    expect((await modelDownload(root, pkg)).state).toBe(followed ? "ready" : "failed");
    expect(asked).toEqual(followed ? [`${pkg.baseUrl}/config.json`, target] : [`${pkg.baseUrl}/config.json`]);
  });
});
