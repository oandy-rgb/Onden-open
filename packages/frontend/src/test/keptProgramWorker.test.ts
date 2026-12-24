// The rules of the program kept on a device (browser-sw/kept-program.js), run in Node with a fake Cache Storage and a fake
// host: what a cut download leaves, what a newer build may replace, and that only its own caches are ever touched.
// The same in a real browser: e2e/browser-app/offlineOpen.mjs.
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { seedFrom } from "./helpers/propsConfig";

const source = readFileSync(resolve(__dirname, "../../browser-sw/kept-program.js"), "utf8");
const SCOPE = "https://host.test/onden/";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

class FakeCache {
  entries = new Map<string, Response>();
  constructor(private full: () => boolean) {}
  async match(request: string | { url: string }) { return this.entries.get(typeof request === "string" ? request : request.url)?.clone(); }
  async put(request: string | { url: string }, response: Response) {
    if (this.full()) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
    this.entries.set(typeof request === "string" ? request : request.url, response);
  }
  async keys() { return [...this.entries.keys()].map((url) => ({ url })); }
  async delete(request: string | { url: string }) { return this.entries.delete(typeof request === "string" ? request : request.url); }
}

/** One origin's storage, shared by the workers of its builds. */
function device() {
  const stores = new Map<string, FakeCache>();
  const state = { full: false, quota: 10e9, saveData: false, pages: 1 };
  const caches = {
    open: async (name: string) => { if (!stores.has(name)) stores.set(name, new FakeCache(() => state.full)); return stores.get(name)!; },
    has: async (name: string) => stores.has(name),
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  return { stores, state, caches };
}

const BUILD = (build: string, files: Record<string, string>) => ({
  program: { build, files: Object.entries(files).map(([path, body]) => ({ path, size: body.length, sha256: sha(body) })), onDemand: ["ocr/1/"], absent: ["initdb.wasm"] },
  files,
});

/** A Service Worker of `build` on that device, downloading from a host that serves `served` (its own files unless told). */
function worker(on: ReturnType<typeof device>, build: ReturnType<typeof BUILD>, host: { served?: Record<string, string>; cut?: () => boolean; offline?: boolean } = {}) {
  const listeners = new Map<string, (event: unknown) => void>();
  const fetched: string[] = [];
  let skipped = false;
  const self = {
    location: new URL(`${SCOPE}media-sw.js`),
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    skipWaiting: async () => { skipped = true; },
    clients: { claim: async () => {}, matchAll: async () => Array.from({ length: on.state.pages }, () => ({ url: SCOPE })) },
    navigator: { get connection() { return { saveData: on.state.saveData }; }, storage: { estimate: async () => ({ quota: on.state.quota, usage: 0 }) } },
  };
  const fetch = async (input: string | { url: string }) => {
    const url = typeof input === "string" ? input : input.url;
    if (host.offline) throw new TypeError("offline");
    const path = url.slice(SCOPE.length) || "./";
    fetched.push(path);
    const body = (host.served ?? build.files)[path];
    if (body === undefined) return new Response("no", { status: 404 });
    // A cut transfer: the body ends early (a browser may also report it as a failed fetch).
    if (host.cut?.()) return new Response(body.slice(0, Math.floor(body.length / 2)));
    return new Response(body);
  };
  new Function("self", "caches", "fetch", "crypto", "PROGRAM", source)(self, on.caches, fetch, webcrypto, build.program);
  const lifecycle = async (type: "install" | "activate") => {
    let waited: Promise<unknown> = Promise.resolve();
    listeners.get(type)!({ waitUntil: (p: Promise<unknown>) => { waited = p; } });
    await waited;
  };
  const ask = async (question: string, forBuild = build.program.build) => {
    let waited: Promise<unknown> = Promise.resolve();
    let answer: { state: string; build?: string } | undefined;
    listeners.get("message")!({ data: { type: "onden-program", ask: question, build: forBuild }, ports: [{ postMessage: (a: typeof answer) => { answer = a; } }], waitUntil: (p: Promise<unknown>) => { waited = p; } });
    await waited;
    return answer!;
  };
  const get = async (path: string, mode = "cors") => {
    let responded: Promise<Response> | undefined;
    listeners.get("fetch")!({ request: { url: `${SCOPE}${path}`, method: "GET", mode }, respondWith: (p: Promise<Response> | Response) => { responded = Promise.resolve(p); } });
    return responded ? (await responded).text() : null;
  };
  return { install: () => lifecycle("install"), activate: () => lifecycle("activate"), ask, get, fetched, skipped: () => skipped };
}

const files = (version: string) => ({ "./": `page ${version}`, "worker.js": `worker ${version} ${"x".repeat(50)}`, "assets/same.js": "the same in both builds", [`assets/${version}.js`]: `chunk ${version}` });
const v1 = BUILD("one", files("1"));
const v2 = BUILD("two", files("2"));

/** A device that has the first build kept and served. */
async function keptV1() {
  const on = device();
  const sw = worker(on, v1);
  await sw.install();
  await sw.activate();
  expect((await sw.ask("keep")).state).toBe("ready");
  return { on, sw };
}

describe("the program kept on a device", () => {
  it("serves nothing from a copy until every file is in it, then serves all of it with no network", async () => {
    const on = device();
    const host = { offline: false, cut: undefined as undefined | (() => boolean) };
    const sw = worker(on, v1, host);
    await sw.install();
    expect(sw.skipped()).toBe(true);
    await sw.activate();
    host.cut = () => sw.fetched.at(-1) === "worker.js";
    expect((await sw.ask("keep")).state).toBe("failed");
    expect((await sw.ask("status")).state).toBe("none");
    host.cut = undefined;
    const before = sw.fetched.length;
    expect((await sw.ask("keep")).state).toBe("ready");
    // only what was missing was asked for again
    expect(sw.fetched.slice(before)).not.toEqual(expect.arrayContaining(["./", "worker.js", "assets/same.js", "assets/1.js"]));
    host.offline = true;
    expect(await sw.get("worker.js?temp=1")).toBe(v1.files["worker.js"]);
    expect(await sw.get("?view=notes", "navigate")).toBe("page 1");
    expect(await sw.get("index.html", "navigate")).toBe("page 1");
    expect(await sw.get("initdb.wasm")).toBe("not part of this program");
    expect(await sw.get("build.json")).toBeNull();
  });

  it("leaves no cache behind on a device that keeps nothing (a temporary session)", async () => {
    const on = device();
    const sw = worker(on, v1);
    await sw.install();
    await sw.activate();
    await sw.ask("status");
    expect([...on.stores.keys()]).toEqual([]);
  });

  it("random cuts: whatever arrived, it is ready only with every file right", async () => {
    const seed = seedFrom("KEPT_PROGRAM_SEED");
    console.log(`kept program: seed ${seed} (KEPT_PROGRAM_SEED=${seed} repeats it)`);
    let state = seed >>> 0;
    const random = () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    for (let run = 0; run < 100; run++) {
      const on = device();
      const rate = random();
      const sw = worker(on, v1, { cut: () => random() < rate });
      for (let attempt = 0; attempt < 4; attempt++) {
        const answer = await sw.ask("keep");
        const cache = on.stores.get("onden-program:/onden/:one")!;
        for (const [path, body] of Object.entries(v1.files)) {
          const kept = await cache.match(new URL(path, SCOPE).href);
          if (kept) expect(await kept.text(), `seed ${seed} run ${run}`).toBe(body);
          else expect(answer.state, `seed ${seed} run ${run}`).not.toBe("ready");
        }
      }
    }
  });

  it("a newer build that does not arrive whole fails to install and the older one goes on", async () => {
    const { on, sw } = await keptV1();
    const next = worker(on, v2, { cut: () => next.fetched.at(-1) === "assets/2.js" });
    await expect(next.install()).rejects.toThrow();
    expect(next.skipped()).toBe(false);
    expect(await sw.get("worker.js")).toBe(v1.files["worker.js"]);
    // the same when the host already serves something else than this build was made of
    await expect(worker(on, v2, { served: files("3") }).install()).rejects.toThrow();
    expect((await sw.ask("status")).state).toBe("ready");
  });

  it("a whole newer build waits while another page is open, and only then replaces the older copy", async () => {
    const { on, sw } = await keptV1();
    const next = worker(on, v2);
    await next.install();
    expect(next.skipped()).toBe(false);
    expect(next.fetched).not.toContain("assets/same.js");
    expect(await sw.get("worker.js")).toBe(v1.files["worker.js"]);
    on.state.pages = 2;
    expect((await next.ask("take-over")).state).toBe("other-pages");
    on.state.pages = 1;
    expect((await next.ask("take-over")).state).toBe("taking-over");
    await next.activate();
    expect([...on.stores.keys()].filter((name) => name.startsWith("onden-program:"))).toEqual(["onden-program:/onden/:two"]);
    expect(await next.get("assets/same.js")).toBe("the same in both builds");
  });

  it("no room: nothing is kept, and a full disk drops the half copy; the notes' storage is never touched", async () => {
    const on = device();
    await (await on.caches.open("somebody-elses-cache")).put("https://host.test/x", new Response("mine"));
    on.state.quota = 1000;
    expect((await worker(on, v1).ask("keep")).state).toBe("no-space");
    on.state.quota = 10e9;
    on.state.full = true;
    expect((await worker(on, v1).ask("keep")).state).toBe("no-space");
    expect([...on.stores.keys()]).not.toContain("onden-program:/onden/:one");
    on.state.full = false;
    const sw = worker(on, v1);
    await sw.ask("keep");
    await sw.ask("release");
    expect([...on.stores.keys()]).toEqual(["somebody-elses-cache"]);
  });

  it("on a connection that saves data it downloads only when asked to", async () => {
    const on = device();
    on.state.saveData = true;
    const sw = worker(on, v1);
    expect((await sw.ask("keep")).state).toBe("saving-data");
    expect(sw.fetched).toEqual([]);
    await sw.ask("allow-download");
    expect((await sw.ask("keep")).state).toBe("ready");
    // the consent was for that download, not for the next build
    await expect(worker(on, v2).install()).rejects.toThrow();
  });

  it("does not download for a page of another build", async () => {
    const sw = worker(device(), v1);
    expect((await sw.ask("keep", "two")).state).toBe("other-build");
    expect(sw.fetched).toEqual([]);
  });

  it("a Cache Storage that fails leaves every request to the network, never fails it", async () => {
    const { on, sw } = await keptV1();
    on.caches.has = async () => { throw Object.assign(new Error("broken"), { name: "UnknownError" }); };
    expect(await sw.get("", "navigate")).toBe("page 1");
    expect(await sw.get("assets/1.js")).toBe("chunk 1");
    expect(await sw.get("ocr/1/model.bin")).toBe("no");
    expect(sw.fetched).toEqual(expect.arrayContaining(["./", "assets/1.js", "ocr/1/model.bin"]));
  });

  it("says the host serves the page only when its index and every script and style sheet it loads answer", async () => {
    const page = '<script type="module" crossorigin src="./assets/2.js"></script><link rel="modulepreload" crossorigin href="./assets/same.js"><link rel="stylesheet" href="./assets/2.css"><link rel="icon" href="./gone.png">';
    const whole = { "./": page, "assets/2.js": "chunk 2", "assets/same.js": "same", "assets/2.css": "css 2" };
    const host: { served: Record<string, string>; offline?: boolean } = { served: whole };
    const sw = worker(device(), v1, host);
    expect((await sw.ask("host-serves-page")).state).toBe("serves");
    host.served = { ...whole, "assets/2.css": undefined as unknown as string };
    expect((await sw.ask("host-serves-page")).state).toBe("unreachable");
    host.served = { "assets/2.js": "chunk 2" };
    expect((await sw.ask("host-serves-page")).state).toBe("unreachable");
    host.served = whole;
    host.offline = true;
    expect((await sw.ask("host-serves-page")).state).toBe("unreachable");
  });

  it("says the host serves the page only when the files the local backend starts from answer too (they are not in the index)", async () => {
    const page = '<script type="module" src="./assets/2.js"></script>';
    const whole = { "./": page, "assets/2.js": "chunk 2", "worker.js": "worker 2", "pglite.wasm": "engine" };
    const v1Start = { ...v1, program: { ...v1.program, startup: ["worker.js", "pglite.wasm"] } };
    const host: { served: Record<string, string> } = { served: whole };
    const sw = worker(device(), v1Start, host);
    expect((await sw.ask("host-serves-page")).state).toBe("serves");
    host.served = { ...whole, "worker.js": undefined as unknown as string };
    expect((await sw.ask("host-serves-page")).state).toBe("unreachable");
    host.served = { ...whole, "pglite.wasm": undefined as unknown as string };
    expect((await sw.ask("host-serves-page")).state).toBe("unreachable");
  });
});
