import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// public/sw.js run in a fake service-worker scope: what it stores, and what
// it answers when the network is gone (an offline reload must still start the
// local database and open the screens).

const ORIGIN = "https://onden.test";
const source = readFileSync(resolve(__dirname, "../../public/sw.js"), "utf8");

type Req = { url: string; method: string; mode?: string };
const keyOf = (r: string | Req) => (typeof r === "string" ? new URL(r, ORIGIN).href : r.url);

function makeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name)!;
    return {
      put: async (r: string | Req, res: Response) => { m.set(keyOf(r), res); },
      match: async (r: string | Req) => m.get(keyOf(r))?.clone(),
      add: async (r: string) => {
        const res = await (globalThis as unknown as { swFetch: (r: Req) => Promise<Response> }).swFetch({ url: keyOf(r), method: "GET" });
        if (!res.ok) throw new Error("add failed");
        m.set(keyOf(r), res);
      },
      keys: async () => [...m.keys()].map((url) => ({ url, method: "GET" })),
      delete: async (r: string | Req) => m.delete(keyOf(r)),
    };
  };
  return {
    stores,
    api: {
      open,
      keys: async () => [...stores.keys()],
      has: async (name: string) => stores.has(name),
      delete: async (name: string) => stores.delete(name),
      match: async (r: string | Req) => {
        for (const m of stores.values()) { const hit = m.get(keyOf(r)); if (hit) return hit.clone(); }
        return undefined;
      },
    },
  };
}

let listeners: Record<string, (event: unknown) => void>;
let caches: ReturnType<typeof makeCaches>;
let network: "up" | "down" | "hang";
let fetched: string[];
/** The cache mode of each request the worker sent (a Request's own, or fetch's init). */
let cacheModes: { path: string; cache: string }[];
/** The build the server serves (null: the plain "body of <path>" the older tests read). */
let deployed: string | null;
/** What the server answers with (a broken deploy answers 500). */
let serverStatus: number;
/** The browser's HTTP cache: once the server answered a build, a request that lets the HTTP cache answer gets that
 *  copy without the server being asked — what a history navigation does (e2e/fullstack/offlineShell.spec.ts). */
let httpCache: Map<string, string>;
const ASKS_THE_SERVER = new Set(["no-cache", "no-store", "reload"]);

/** Start this file's worker. `keepCaches`: a new worker (a deploy changed sw.js) over the old one's Cache Storage. */
function boot({ keepCaches = false } = {}) {
  listeners = {};
  if (!keepCaches) caches = makeCaches();
  network = "up";
  fetched = [];
  cacheModes = [];
  if (!keepCaches) { deployed = null; serverStatus = 200; httpCache = new Map(); }
  const fetchImpl = vi.fn(async (r: Req | string, init?: RequestInit) => {
    const path = new URL(keyOf(r)).pathname;
    fetched.push(path);
    const cache = init?.cache ?? (r as { askedCache?: string }).askedCache ?? "default";
    cacheModes.push({ path, cache });
    if (network === "down") throw new TypeError("Failed to fetch");
    // A Wi-Fi with no route out: the request is neither answered nor failed until the connection times out.
    if (network === "hang") return new Promise<Response>(() => {});
    if (deployed === null) return new Response(`body of ${path}`, { status: 200 });
    const stale = httpCache.get(path);
    if (stale !== undefined && !ASKS_THE_SERVER.has(cache)) return new Response(stale, { status: 200 });
    if (serverStatus !== 200) return new Response("Bad Gateway", { status: serverStatus });
    const body = `${path} of ${deployed}`;
    httpCache.set(path, body);
    return new Response(body, { status: 200 });
  });
  (globalThis as unknown as { swFetch: typeof fetchImpl }).swFetch = fetchImpl;
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (event: unknown) => void) => { listeners[type] = fn; },
    skipWaiting: () => {},
    clients: { claim: () => {}, matchAll: async () => [] },
    registration: { showNotification: async () => {} },
  };
  // Node's Request does not keep `cache`: the worker's copies remember what they were asked for.
  class SwRequest extends Request {
    askedCache?: string;
    constructor(input: RequestInfo | URL, init?: RequestInit) { super(input, init); this.askedCache = init?.cache; }
  }
  new Function("self", "caches", "fetch", "Request", source)(self, caches.api, fetchImpl, SwRequest);
}

async function lifecycle(type: "install" | "activate") {
  const waits: Promise<unknown>[] = [];
  listeners[type]({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
  await Promise.all(waits);
}

/** Dispatch a fetch; resolves with the response (or null when not intercepted). */
async function request(path: string, init: { mode?: string; method?: string; cache?: RequestCache } = {}) {
  const waits: Promise<unknown>[] = [];
  let answer: Promise<Response> | null = null;
  // A real Request, so the worker can copy it (new Request(request, …)); the page's mode is set on it, since the
  // constructor refuses "navigate".
  const req = new Request(ORIGIN + path, { method: init.method ?? "GET", cache: init.cache });
  Object.defineProperty(req, "mode", { value: init.mode ?? "cors" });
  listeners.fetch({
    request: req,
    respondWith: (p: Promise<Response>) => { answer = p; },
    waitUntil: (p: Promise<unknown>) => waits.push(p),
  });
  const res = answer ? await (answer as Promise<Response>) : null;
  await Promise.all(waits);
  return res;
}

/** A page whose workspace came up, having loaded `paths` (the worker's "remember" message with `ran`). */
async function ran(...paths: string[]) {
  const waits: Promise<unknown>[] = [];
  listeners.message({ data: { type: "remember", ran: true, urls: paths.map((path) => ORIGIN + path) }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
  await Promise.all(waits);
}

beforeEach(async () => {
  boot();
  await lifecycle("install");
  await lifecycle("activate");
});

describe("service worker offline cache", () => {
  it("installs the shell and the local database engine", async () => {
    const cached = [...caches.stores.values()].flatMap((m) => [...m.keys()].map((u) => new URL(u).pathname));
    expect(cached).toEqual(expect.arrayContaining(["/", "/sql.js/sql-wasm-browser.wasm"]));
  });

  it("an offline reload gets the shell, the wasm and every build file it loaded before", async () => {
    await request("/?view=notes", { mode: "navigate" });
    await request("/_astro/AppRoot.abc123.js");
    await request("/fonts/plex-sans-400.woff2");
    network = "down";
    expect(await (await request("/?view=notes&node=x", { mode: "navigate" }))!.text()).toBe("body of /");
    expect((await request("/sql.js/sql-wasm-browser.wasm"))!.status).toBe(200);
    expect(await (await request("/_astro/AppRoot.abc123.js"))!.text()).toBe("body of /_astro/AppRoot.abc123.js");
    expect((await request("/fonts/plex-sans-400.woff2"))!.status).toBe(200);
  });

  it("never answers a HEAD itself: lib/lazyWithReload asks the real server whether a file is gone, offline or not", async () => {
    await request("/", { mode: "navigate" });
    await request("/_astro/Foo.abc123.js");
    for (const network_ of ["up", "down"] as const) {
      network = network_;
      fetched = [];
      // Cached or not, an offline-shell page or a stored file must not stand in for the server's answer.
      expect(await request("/_astro/Foo.abc123.js", { method: "HEAD" })).toBeNull();
      expect(await request("/_astro/NeverLoaded.def456.css", { method: "HEAD" })).toBeNull();
      expect(await request("/", { method: "HEAD" })).toBeNull();
      expect(fetched).toEqual([]); // the worker did not fetch, store or answer anything
    }
  });

  it("serves a hashed build file from the cache without the network", async () => {
    await request("/_astro/TagsOverview.D_0x.js");
    fetched = [];
    await request("/_astro/TagsOverview.D_0x.js");
    expect(fetched).toEqual([]);
  });

  it("asks the network first for files whose name does not change with the content", async () => {
    await request("/sql.js/sql-wasm-browser.wasm");
    fetched = [];
    await request("/sql.js/sql-wasm-browser.wasm");
    expect(fetched).toEqual(["/sql.js/sql-wasm-browser.wasm"]);
  });

  // #2361: the local copy's worker fetches its wasm through here before it can open the copy. On a network that
  // never answers it waited for the connection to time out, and the page stayed on the boot spinner.
  it("a network that keeps a static file waiting is given up on after a few seconds when a cached copy exists", async () => {
    vi.useFakeTimers();
    try {
      network = "hang";
      let answer: Promise<Response> | null = null;
      listeners.fetch({
        request: { url: `${ORIGIN}/sql.js/sql-wasm-browser.wasm`, method: "GET", mode: "cors" },
        respondWith: (p: Promise<Response>) => { answer = p; },
        waitUntil: () => {},
      });
      let settled: Response | null = null;
      void answer!.then((res) => { settled = res; });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(settled).toBeNull(); // still waiting for the network
      await vi.advanceTimersByTimeAsync(1_500);
      expect(settled!.status).toBe(200);
      expect(await settled!.text()).toBe("body of /sql.js/sql-wasm-browser.wasm");
    } finally { vi.useRealTimers(); }
  });

  // A Wi-Fi with no route out but a VPN still up: the app's own page waited 129 s for the connection to time out before
  // the worker fell back to the cached shell.
  it("opening the app on a network that never answers gets the cached shell after a few seconds", async () => {
    await request("/", { mode: "navigate" });
    vi.useFakeTimers();
    try {
      network = "hang";
      let answer: Promise<Response> | null = null;
      listeners.fetch({
        request: { url: `${ORIGIN}/?view=notes&node=x`, method: "GET", mode: "navigate" },
        respondWith: (p: Promise<Response>) => { answer = p; },
        waitUntil: () => {},
      });
      let settled: Response | null = null;
      void answer!.then((res) => { settled = res; });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(settled).toBeNull(); // a slow but working network still gets its chance
      await vi.advanceTimersByTimeAsync(1_500);
      expect(await settled!.text()).toBe("body of /");
    } finally { vi.useRealTimers(); }
  });

  it("a site page on a network that never answers keeps waiting: the app shell is not its content", async () => {
    await request("/", { mode: "navigate" });
    vi.useFakeTimers();
    try {
      network = "hang";
      let answer: Promise<Response> | null = null;
      listeners.fetch({
        request: { url: `${ORIGIN}/site/about`, method: "GET", mode: "navigate" },
        respondWith: (p: Promise<Response>) => { answer = p; },
        waitUntil: () => {},
      });
      let settled: Response | null = null;
      void answer!.then((res) => { settled = res; });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("an app shell answer that arrives after the wait is kept, and is the shell once it has run", async () => {
    await request("/", { mode: "navigate" });
    vi.useFakeTimers();
    try {
      let release!: (res: Response) => void;
      (globalThis as unknown as { swFetch: { mockImplementationOnce: (fn: () => Promise<Response>) => void } }).swFetch
        .mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }));
      const waits: Promise<unknown>[] = [];
      let answer: Promise<Response> | null = null;
      listeners.fetch({
        request: { url: `${ORIGIN}/`, method: "GET", mode: "navigate" },
        respondWith: (p: Promise<Response>) => { answer = p; },
        waitUntil: (p: Promise<unknown>) => waits.push(p),
      });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await (await answer!).text()).toBe("body of /");
      release(new Response("newer shell", { status: 200 }));
      await vi.advanceTimersByTimeAsync(0);
      await Promise.all(waits);
      expect(await caches.api.match("/").then((r) => r!.text())).toBe("body of /");
      await ran();
      expect(await caches.api.match("/").then((r) => r!.text())).toBe("newer shell");
    } finally { vi.useRealTimers(); }
  });

  it("without a cached copy a slow static file is still waited for", async () => {
    vi.useFakeTimers();
    try {
      let release!: (res: Response) => void;
      (globalThis as unknown as { swFetch: { mockImplementationOnce: (fn: () => Promise<Response>) => void } }).swFetch
        .mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }));
      let answer: Promise<Response> | null = null;
      listeners.fetch({
        request: { url: `${ORIGIN}/icon-192.png`, method: "GET", mode: "cors" },
        respondWith: (p: Promise<Response>) => { answer = p; },
        waitUntil: () => {},
      });
      let settled: Response | null = null;
      void answer!.then((res) => { settled = res; });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBeNull();
      release(new Response("late icon", { status: 200 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(await settled!.text()).toBe("late icon");
    } finally { vi.useRealTimers(); }
  });

  it("refreshes the offline shell on every successful app load, but not from other pages", async () => {
    await request("/", { mode: "navigate" });
    const shell = () => caches.api.match("/").then((r) => r!.text());
    expect(await shell()).toBe("body of /");
    await request("/site/about", { mode: "navigate" });
    expect(await shell()).toBe("body of /");
  });

  // A history navigation (back/forward, a phone restoring a closed PWA) would otherwise be answered from the HTTP
  // cache's copy from before a deploy, and that copy would become the shell (e2e/fullstack/offlineShell.spec.ts).
  it("asks the server for the page: the HTTP cache may answer only what the server confirmed", async () => {
    cacheModes = [];
    await request("/?view=notes", { mode: "navigate" });
    expect(cacheModes).toEqual([{ path: "/", cache: "no-cache" }]);
  });

  it("a first install fetches the server's page as the shell; an updated worker keeps the shell it finds", async () => {
    boot();
    await lifecycle("install");
    expect(cacheModes).toContainEqual({ path: "/", cache: "no-cache" });
    cacheModes = [];
    boot({ keepCaches: true }); // a changed sw.js installs over the same Cache Storage, which already holds a shell
    await lifecycle("install");
    await lifecycle("activate");
    expect(cacheModes.filter((m) => m.path === "/")).toEqual([]);
  });

  it("a page cannot have the shell replaced: there is no message for it", async () => {
    const waits: Promise<unknown>[] = [];
    const answers: unknown[] = [];
    fetched = [];
    listeners.message({ data: { type: "refresh-shell" }, ports: [{ postMessage: (m: unknown) => answers.push(m) }], waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    expect(answers).toEqual([]);
    expect(fetched).toEqual([]);
  });

  it("an update drops its own older caches and keeps everyone else's", async () => {
    await caches.api.open("onden-v4");
    await caches.api.open("onden-share-inbox");
    await caches.api.open("onden-fonts-v1");
    await lifecycle("activate");
    expect((await caches.api.keys()).sort()).toEqual(["onden-fonts-v1", "onden-share-inbox", "onden-v5"]);
  });

  it("stores what a first visit loaded before the worker took over", async () => {
    const waits: Promise<unknown>[] = [];
    listeners.message({
      data: { type: "remember", urls: [`${ORIGIN}/_astro/client.x1.js`, `${ORIGIN}/fonts/plex-sans-400.woff2`, `${ORIGIN}/api/bootstrap`, "https://cdn.example/a.js"] },
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    await Promise.all(waits);
    network = "down";
    expect((await request("/_astro/client.x1.js"))!.status).toBe(200);
    expect((await request("/fonts/plex-sans-400.woff2"))!.status).toBe(200);
    expect(fetched).not.toContain("/api/bootstrap");
  });

  it("leaves the API, writes and other origins to the page", async () => {
    expect(await request("/api/bootstrap")).toBeNull();
    expect(await request("/api/nodes", { method: "POST" })).toBeNull();
    const waits: unknown[] = [];
    let answered = false;
    listeners.fetch({ request: { url: "https://cdn.example/x.js", method: "GET", mode: "cors" }, respondWith: () => { answered = true; }, waitUntil: (p: unknown) => waits.push(p) });
    expect(answered).toBe(false);
  });

  it("a file never fetched online fails offline instead of hanging", async () => {
    network = "down";
    const res = await request("/_astro/NeverLoaded.js");
    expect(res!.type).toBe("error");
  });
});

// How a broken or old worker gets out of the way (docs/agents/decisions-core-sync.md, 「壞掉的 service worker 怎麼自救」):
// after a deploy the offline shell is that deploy's page from the first opening that reaches the server, and never a build
// this device has not opened (its code files would not be cached: e2e/fullstack/offlineShell.spec.ts).
// Handing the page one branch of the network's stream while the other goes to the cache makes Chromium drop the page's
// request now and then, and an open workspace then shows its error screen (the file is not asked for twice).
describe("a build file is handed to the page only once it has all arrived", () => {
  /** The network answers with a body this test feeds by hand. */
  function fedByHand() {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    (globalThis as unknown as { swFetch: { mockImplementationOnce: (f: () => Promise<Response>) => void } }).swFetch
      .mockImplementationOnce(async () => new Response(new ReadableStream<Uint8Array>({ start: (c) => { body = c; } })));
    return {
      send: (text: string) => body.enqueue(new TextEncoder().encode(text)),
      end: () => body.close(),
      cut: () => body.error(new TypeError("network error")),
    };
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("waits for the whole file, then keeps the same bytes", async () => {
    const network = fedByHand();
    let answered = false;
    const answer = request("/_astro/part.js").then((res) => { answered = true; return res; });
    await settled();
    network.send("export default ");
    await settled();
    expect(answered).toBe(false);
    network.send("1;");
    network.end();
    expect(await (await answer)!.text()).toBe("export default 1;");
    expect(await (await request("/_astro/part.js"))!.text()).toBe("export default 1;");
    expect(fetched).not.toContain("/_astro/part.js"); // the second answer is the kept copy (the first was fed by hand)
  });

  it("a file that is cut off on the way fails, and nothing of it is kept", async () => {
    const network = fedByHand();
    const answer = request("/_astro/part.js");
    await settled();
    network.send("export def");
    network.cut();
    expect((await answer)!.type).toBe("error");
    expect((await (await request("/_astro/part.js"))!.text())).toBe("body of /_astro/part.js");
  });
});

describe("after a deploy the offline shell follows the first opening that reaches the server", () => {
  const shell = () => caches.api.match("/").then((r) => r?.text());
  /** A device that used build v1 for a while: its shell and its HTTP cache both hold v1's page. */
  async function deviceOnV1() {
    boot();
    deployed = "v1";
    await lifecycle("install");
    await lifecycle("activate");
    await request("/?view=notes", { mode: "navigate" });
    expect(await shell()).toBe("/ of v1");
    expect(httpCache.get("/")).toBe("/ of v1");
  }

  it("a deploy that changes sw.js: the new worker keeps the v1 shell (offline it opens), and the next opening online is v2", async () => {
    await deviceOnV1();
    deployed = "v2";
    boot({ keepCaches: true }); // the browser found a changed /sw.js and runs the new one over the same Cache Storage
    await lifecycle("install");
    await lifecycle("activate");
    expect(await shell()).toBe("/ of v1"); // v2's code files were never fetched here
    network = "down";
    expect(await (await request("/?view=notes", { mode: "navigate" }))!.text()).toBe("/ of v1");
    network = "up";
    expect(await (await request("/?view=notes", { mode: "navigate" }))!.text()).toBe("/ of v2");
    await ran();
    expect(await shell()).toBe("/ of v2");
  });

  it("a deploy that leaves sw.js as it was: the first opening online, even one the HTTP cache would answer, stores the new page", async () => {
    await deviceOnV1();
    deployed = "v2";
    // A back/forward navigation lets the HTTP cache answer; the worker asks the server anyway.
    const opened = await request("/?view=notes&node=x", { mode: "navigate", cache: "force-cache" });
    expect(await opened!.text()).toBe("/ of v2");
    await ran();
    expect(await shell()).toBe("/ of v2");
  });

  it("a deploy while the device is offline: the old shell keeps working, and the next opening that reaches the server replaces it", async () => {
    await deviceOnV1();
    deployed = "v2";
    network = "down";
    expect(await (await request("/", { mode: "navigate" }))!.text()).toBe("/ of v1");
    expect(await shell()).toBe("/ of v1");
    network = "up";
    expect(await (await request("/", { mode: "navigate" }))!.text()).toBe("/ of v2");
    await ran();
    expect(await shell()).toBe("/ of v2");
  });

  it("a deploy that answers with an error never replaces a good shell", async () => {
    await deviceOnV1();
    httpCache.clear();
    deployed = "v2";
    serverStatus = 502;
    await request("/", { mode: "navigate" });
    boot({ keepCaches: true });
    await lifecycle("install");
    await lifecycle("activate");
    expect(await shell()).toBe("/ of v1");
  });

  it("never keeps a copy of sw.js itself, so it cannot answer the browser's update check", async () => {
    deployed = "v1";
    await request("/sw.js");
    const cached = [...caches.stores.values()].flatMap((m) => [...m.keys()].map((u) => new URL(u).pathname));
    expect(cached).not.toContain("/sw.js");
  });
});

// The gateway answers 502/503/504 while the server behind it is down or restarting: the device's own copy must open.
describe("a gateway error is not an answer when this device holds a copy", () => {
  it.each([502, 503, 504])("%i opens the cached shell and serves the cached static file", async (status) => {
    deployed = "v1"; // the shell is the one the install stored
    await request("/", { mode: "navigate" });
    await request("/fonts/plex-sans-400.woff2");
    httpCache.clear();
    serverStatus = status;
    const page = await request("/?view=notes", { mode: "navigate" });
    expect([page!.status, await page!.text()]).toEqual([200, "body of /"]);
    expect((await request("/fonts/plex-sans-400.woff2"))!.status).toBe(200);
  });

  it("without a copy the gateway's own answer is passed on, and so is any other error", async () => {
    deployed = "v1";
    serverStatus = 502;
    expect((await request("/fonts/never-loaded.woff2"))!.status).toBe(502);
    serverStatus = 500;
    expect((await request("/", { mode: "navigate" }))!.status).toBe(500);
  });
});

// A new page replaces the shell only once a page running it has said so: its code files are then on this device.
// Before that (the page arrived, the connection dropped before its code did) the old build must still open offline.
describe("a new build becomes the offline shell only after it has run here", () => {
  const page = (build: string) => `<!doctype html><link rel="stylesheet" href="/_astro/page-${build}.css">`
    + `<astro-island component-url="/_astro/AppRoot-${build}.js"></astro-island>`;
  const files = (build: string) => [`/_astro/page-${build}.css`, `/_astro/AppRoot-${build}.js`];
  const shell = () => caches.api.match("/").then((r) => r!.text());
  const serve = (build: string) => (globalThis as unknown as { swFetch: { mockImplementationOnce: (fn: () => Promise<Response>) => void } })
    .swFetch.mockImplementationOnce(async () => new Response(page(build), { status: 200 }));
  /** A device whose shell is v1 and holds v1's files. */
  async function onV1() {
    boot();
    serve("v1");
    await request("/", { mode: "navigate" });
    for (const path of files("v1")) await request(path);
  }

  it("answers the page once the shell is swapped: the page opens its local copy only after that", async () => {
    deployed = "v1";
    await request("/?view=notes", { mode: "navigate" });
    deployed = "v2";
    await request("/?view=notes", { mode: "navigate" });
    const waits: Promise<unknown>[] = [];
    let shellAtAnswer: Promise<string | undefined> | undefined;
    const port = { postMessage: () => { shellAtAnswer = caches.api.match("/").then((r) => r?.text()); } };
    const code = `${ORIGIN}/_astro/entry-v2.js`;
    await request("/_astro/entry-v2.js");
    listeners.message({ data: { type: "remember", ran: true, urls: [code] }, ports: [port], waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    expect(await shellAtAnswer).toContain("v2");
  });

  it("the new page arrives, its code does not, the device goes offline: the shell still names files it holds", async () => {
    await onV1();
    serve("v2");
    expect(await (await request("/", { mode: "navigate" }))!.text()).toBe(page("v2"));
    network = "down";
    const opened = await (await request("/", { mode: "navigate" }))!.text();
    for (const [path] of opened.matchAll(/\/_astro\/[^"]+/g)) expect((await request(path))!.type, path).not.toBe("error");
  });

  it("the old page saying it runs does not swap in the new one; the new page saying so does", async () => {
    await onV1();
    serve("v2");
    await request("/", { mode: "navigate" });
    await ran(...files("v1"));
    expect(await shell()).toBe(page("v1"));
    for (const path of files("v2")) await request(path);
    await ran(...files("v2"));
    expect(await shell()).toBe(page("v2"));
  });

  it("while a newer page waits to run, a slow network is given longer than the usual wait, but not for ever", async () => {
    await onV1();
    serve("v2");
    await request("/", { mode: "navigate" });
    vi.useFakeTimers();
    try {
      network = "hang";
      let settled: Response | null = null;
      listeners.fetch({
        request: { url: `${ORIGIN}/`, method: "GET", mode: "navigate" },
        respondWith: (p: Promise<Response>) => { void p.then((res) => { settled = res; }); },
        waitUntil: () => {},
      });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(settled).toBeNull();
      await vi.advanceTimersByTimeAsync(11_000);
      expect(await settled!.text()).toBe(page("v1"));
    } finally { vi.useRealTimers(); }
  });
});

describe("the name of the waiting page", () => {
  it("is the same in the page as in the service worker", async () => {
    const sw = readFileSync(resolve(__dirname, "../../public/sw.js"), "utf8");
    const name = /const PENDING_SHELL = "([^"]+)"/.exec(sw)![1];
    const page = readFileSync(resolve(__dirname, "../lib/rememberLoadedFiles.ts"), "utf8");
    expect(page).toContain(`caches?.match("${name}")`);
  });
});

describe("pdf.js's own files", () => {
  it("are kept the first time a PDF asks for one, and answered without a network", async () => {
    const path = "/pdfjs/6.2.108/wasm/jbig2.wasm";
    await request(path);
    network = "down";
    expect(await (await request(path))!.text()).toBe(`body of ${path}`);
  });
});

describe("service worker: which program an address opens", () => {
  const open = async (path: string) => await request(path, { mode: "navigate" });
  const sentTo = (res: Response | null) => (res?.status === 302 ? res.headers.get("location") : null);

  it("a device that keeps its own copy is sent to that program, query and all, and the server page's files go", async () => {
    await caches.api.open("onden-own-copy");
    expect(sentTo(await open("/?capture=1"))).toBe(`${ORIGIN}/own/?capture=1`);
    expect(await caches.api.has("onden-v5")).toBe(false);
    expect(await caches.api.has("onden-own-copy")).toBe(true);
  });

  it("any other device is sent from the own copy's address to the server page", async () => {
    for (const path of ["/own", "/own/", "/own/index.html"]) expect(sentTo(await open(path)), path).toBe(`${ORIGIN}/`);
    expect(sentTo(await open("/"))).toBeNull();
  });

  it("the own copy's page is left to the network: nothing of it is kept or answered from the server page's files", async () => {
    await caches.api.open("onden-own-copy");
    network = "down";
    await expect(open("/own/")).rejects.toThrow("Failed to fetch");
  });
});

describe("service worker and the device's own copy", () => {
  // The page being left may still be saving files when "/" is sent to the other program: nothing of it may be written back.
  it("a file that arrives after the choice is made is not kept for the server page", async () => {
    await request("/", { mode: "navigate" });
    let release!: (res: Response) => void;
    (globalThis as unknown as { swFetch: { mockImplementationOnce: (fn: () => Promise<Response>) => void } }).swFetch
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }));
    const saving = request("/_astro/Late.abc123.js");
    await vi.waitFor(() => expect(release).toBeDefined());
    await caches.api.open("onden-own-copy");
    await request("/", { mode: "navigate" });
    release(new Response("late", { status: 200 }));
    await saving;
    expect([...(caches.stores.get("onden-v5")?.keys() ?? [])]).toEqual([]);
  });

  it("…nor one whose save was already under way when the choice was made", async () => {
    await request("/", { mode: "navigate" });
    const open = caches.api.open;
    let chosen = false;
    // the choice and the redirect's delete happen between the worker opening its cache and putting into it
    caches.api.open = async (name: string) => {
      const cache = await open(name);
      if (name !== "onden-v5" || chosen) return cache;
      return { ...cache, put: async (r: string | Req, res: Response) => {
        chosen = true;
        await open("onden-own-copy");
        await caches.api.delete("onden-v5");
        await (await open(name)).put(r, res);
      } };
    };
    await request("/_astro/Late.abc123.js");
    expect([...(caches.stores.get("onden-v5")?.keys() ?? [])]).toEqual([]);
  });

  it("the page that sets the own copy up is not sent back to the server page", async () => {
    expect(await request("/own/?keep=1", { mode: "navigate" })).not.toMatchObject({ status: 302 });
    expect((await request("/own/", { mode: "navigate" }))!.status).toBe(302);
  });
});
