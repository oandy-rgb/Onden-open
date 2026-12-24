// The program kept on this device, so the browser app opens with no network (docs/architecture/browser-app.md §23).
// The browser app's one Service Worker is this file followed by media-sw.js (uploaded pictures); scripts/browserProgram.mjs
// puts `const PROGRAM = {…}` in front: the build's id and every file of it with its size and SHA-256.
//
// The rule that keeps versions apart: ONE worker is ONE build. It serves only the copy of its own build, and only once
// that copy is complete (every file fetched and its SHA-256 the manifest's, then a marker written). Where there is no
// complete copy of its own, requests go to the network as if there were no worker. A newer worker installs only after it
// has its whole copy, and then waits until no page uses the old one (or the page asks, with no other page open):
//   a broken or half download → the install fails → the old worker and its copy stay;
//   an old open tab            → still served by the old worker;
//   nothing kept yet           → nothing to protect: the newer worker takes over at once (the first visit's pictures).
// Nothing here touches anything but its own caches (`onden-program:<scope>:…`, `onden-on-demand:<scope>`): never the notes.

/* global PROGRAM */

const SCOPE = new URL("./", self.location.href).href;
const SCOPE_PATH = new URL(SCOPE).pathname;
const PROGRAM_PREFIX = `onden-program:${SCOPE_PATH}:`;
const OWN_CACHE = `${PROGRAM_PREFIX}${PROGRAM.build}`;
/** Large optional files (PROGRAM.onDemand: the text recogniser), kept once they were used. */
const ON_DEMAND_CACHE = `onden-on-demand:${SCOPE_PATH}`;
/** Written last into a program cache: every file of that build is in it. */
const COMPLETE = `${SCOPE}__program-complete__`;
/** The person asked for the next download although the connection saves data. */
const ALLOWED = `${SCOPE}__download-allowed__`;
/** Room left over for the notes: the program is not kept where it would take the last of the space. */
const SPARE_BYTES = 200 * 1024 * 1024;
/** How long one "keep" message downloads before it answers (a Service Worker event must not run for minutes). */
const BATCH_MS = 10000;
const PARALLEL = 4;

const addressOf = (path) => new URL(path, SCOPE).href;
const FILES = new Map(PROGRAM.files.map((file) => [new URL(file.path, SCOPE).pathname, file]));

const isComplete = async (name) => (await caches.has(name)) && !!(await (await caches.open(name)).match(COMPLETE));

/** The program caches of this folder that hold another build. */
const otherPrograms = async () => (await caches.keys()).filter((name) => name.startsWith(PROGRAM_PREFIX) && name !== OWN_CACHE);

async function anotherBuildIsKept() {
  for (const name of await otherPrograms()) if (await isComplete(name)) return true;
  return false;
}

/** Whether this worker has its whole copy, where it already knows: false → requests are left to the browser untouched (a
 *  worker that answered every one of them made a first visit seconds slower on a slow processor). Unknown right after the
 *  browser wakes the worker, which then looks in the cache. */
let ownComplete;
void isComplete(OWN_CACHE).then((complete) => { ownComplete ??= complete; }, () => {});

const savesData = () => self.navigator?.connection?.saveData === true;
/** The on-demand cache if there is one: a page that keeps nothing (a temporary session) must be left with no cache of ours. */
const onDemandCache = async () => ((await caches.has(ON_DEMAND_CACHE)) ? caches.open(ON_DEMAND_CACHE) : null);
const downloadAllowed = async () => !!(await (await onDemandCache())?.match(ALLOWED));

async function sha256(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The kept answer for a file, without the headers that described how it travelled. */
function keptResponse(response, body, hash) {
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.set("x-onden-sha256", hash);
  return new Response(body, { status: 200, headers });
}

/** One file into `cache`: from an older kept build when the bytes are the same, else from the host. Throws on anything
 *  but exactly the bytes this build was made of, so a half download or a deploy in the middle never enters the copy. */
async function keepFile(cache, older, file) {
  const address = addressOf(file.path);
  for (const name of older) {
    const found = await (await caches.open(name)).match(address);
    if (found && found.headers.get("x-onden-sha256") === file.sha256) return cache.put(address, found);
  }
  // A hashed name under assets/ never changes content, so what the browser already downloaded will do.
  const response = await fetch(address, { cache: file.path.startsWith("assets/") ? "default" : "no-cache" });
  if (!response.ok) throw new Error(`${file.path}: ${response.status}`);
  const body = await response.arrayBuffer();
  const hash = await sha256(body);
  if (hash !== file.sha256) throw new Error(`${file.path}: not the file of this build`);
  return cache.put(address, keptResponse(response, body, hash));
}

/** Download what is missing of this build, for at most `budgetMs`. */
async function keep(budgetMs) {
  const started = Date.now();
  const total = PROGRAM.files.length;
  if (await isComplete(OWN_CACHE)) { ownComplete = true; return { state: "ready" }; }
  if (savesData() && !(await downloadAllowed())) return { state: "saving-data" };
  const cache = await caches.open(OWN_CACHE);
  const have = new Set((await cache.keys()).map((request) => request.url));
  const missing = PROGRAM.files.filter((file) => !have.has(addressOf(file.path)));
  const estimate = await self.navigator?.storage?.estimate?.();
  const needed = missing.reduce((sum, file) => sum + file.size, 0);
  if (estimate?.quota !== undefined && estimate.quota - (estimate.usage ?? 0) < needed + SPARE_BYTES) return { state: "no-space" };
  const older = await otherPrograms();
  let next = 0;
  let failure = null;
  const run = async () => {
    while (!failure && next < missing.length && Date.now() - started < budgetMs) {
      const file = missing[next++];
      try {
        await keepFile(cache, older, file);
      } catch (error) {
        failure = error;
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, run));
  if (failure?.name === "QuotaExceededError") {
    await caches.delete(OWN_CACHE);
    return { state: "no-space" };
  }
  const done = (await cache.keys()).length;
  if (failure) return { state: "failed", done, total };
  if (done < total) return { state: "getting", done, total };
  await cache.put(COMPLETE, new Response("complete"));
  ownComplete = true;
  await (await onDemandCache())?.delete(ALLOWED);
  return { state: "ready" };
}

/** Whether the host serves a whole page right now: its index, every script and style sheet the index loads, and the files
 *  the local backend starts from (PROGRAM.startup: its worker and database engine, which the index does not name). Asked
 *  before the kept copy is given up for a build that could not be kept: a host that answers only in part would leave a page
 *  that opens nowhere, with a network or without. Those files keep their names from build to build, so this build's list
 *  names the newer one's. Only whether each answers is asked: a body is let go unread (the engine is megabytes). Fetched
 *  by the worker itself, so the kept copy does not answer. */
async function hostServesPage() {
  try {
    const index = await fetch(SCOPE, { cache: "no-store" });
    if (!index.ok) return false;
    const html = await index.text();
    const loads = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"|<link\b(?=[^>]*\brel="(?:modulepreload|stylesheet)")[^>]*\bhref="([^"]+)"/g)]
      .map((m) => new URL(m[1] ?? m[2], SCOPE))
      .concat((PROGRAM.startup ?? []).map((path) => new URL(path, SCOPE)))
      .filter((url) => url.origin === self.location.origin);
    const answers = await Promise.all(loads.map((url) => fetch(url.href, { cache: "no-store" }).then((r) => { void r.body?.cancel().catch(() => {}); return r.ok; }, () => false)));
    return answers.every(Boolean);
  } catch {
    return false;
  }
}

/** Give the space back: every kept build and the on-demand files. The notes are elsewhere. */
async function release() {
  for (const name of [OWN_CACHE, ...(await otherPrograms()), ON_DEMAND_CACHE]) await caches.delete(name);
  ownComplete = false;
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    if (!(await anotherBuildIsKept())) { await self.skipWaiting(); return; }
    // A newer build: all of it, or this worker is thrown away and the kept one goes on.
    const answer = await keep(Infinity);
    if (answer.state !== "ready") throw new Error(`the newer program was not kept: ${answer.state}`);
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    // Older copies go once this one can stand in for them (or there is none to lose).
    if ((await isComplete(OWN_CACHE)) || !(await anotherBuildIsKept())) for (const name of await otherPrograms()) await caches.delete(name);
    // On-demand files of another version of themselves (their folder names it).
    const onDemand = await onDemandCache();
    for (const request of (await onDemand?.keys()) ?? []) {
      if (request.url !== ALLOWED && !PROGRAM.onDemand.some((folder) => request.url.startsWith(addressOf(folder)))) await onDemand.delete(request);
    }
    // Take over the pages that are already open (the first visit, which loaded before this worker existed).
    await self.clients.claim();
  })());
});

const answers = {
  status: async () => ({ build: PROGRAM.build, state: (await isComplete(OWN_CACHE)) ? "ready" : "none" }),
  keep: async (ask) => (ask.build === PROGRAM.build ? keep(BATCH_MS) : { state: "other-build" }),
  "allow-download": async () => { await (await caches.open(ON_DEMAND_CACHE)).put(ALLOWED, new Response("yes")); return { state: "allowed" }; },
  release: async () => { await release(); return { state: "none" }; },
  "host-serves-page": async () => ({ state: (await hostServesPage()) ? "serves" : "unreachable" }),
  // The waiting worker, asked by a page at its start. With another page open it stays waiting: that page is the old build.
  "take-over": async () => {
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (pages.filter((page) => page.url.startsWith(SCOPE)).length > 1) return { state: "other-pages" };
    // Answered before the change, which the browser makes only when the old worker is done.
    void self.skipWaiting();
    return { state: "taking-over" };
  },
};

self.addEventListener("message", (event) => {
  const ask = event.data;
  const port = event.ports[0];
  if (ask?.type !== "onden-program" || !port || !Object.hasOwn(answers, ask.ask)) return;
  event.waitUntil(answers[ask.ask](ask).catch(() => ({ state: "failed" })).then((answer) => port.postMessage(answer)));
});

/** The manifest's file a request is for: the address without its query; a folder's page is its index. */
function fileFor(url, navigation) {
  if (navigation && url.pathname === `${SCOPE_PATH}index.html`) return FILES.get(SCOPE_PATH);
  if (navigation && url.pathname === `${SCOPE_PATH}temp/index.html`) return FILES.get(`${SCOPE_PATH}temp/`);
  return FILES.get(url.pathname);
}

/** The kept answer, or null where there is none. A Cache Storage that fails (the browser's own error) is no answer: the
 *  request then goes to the network as if there were no worker, never fails because of the copy. */
async function keptAnswer(file) {
  try {
    if (!(await isComplete(OWN_CACHE))) return null;
    const found = await (await caches.open(OWN_CACHE)).match(addressOf(file.path));
    // A new Response so that it has no address of its own: a worker script keeps the query it was asked with.
    return found ? new Response(found.body, { status: 200, headers: found.headers }) : null;
  } catch {
    return null;
  }
}

async function fromKeptProgram(request, file) {
  return (await keptAnswer(file)) ?? fetch(request);
}

async function onDemandFile(request) {
  const found = await onDemandCache().then((cache) => cache?.match(request), () => null);
  if (found) return found;
  const response = await fetch(request);
  // Kept only on a device that keeps the program: a temporary session leaves nothing behind.
  const keeps = await isComplete(OWN_CACHE).catch(() => false);
  if (response.status === 200 && keeps) await caches.open(ON_DEMAND_CACHE).then((cache) => cache.put(request, response.clone())).catch(() => {});
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const file = fileFor(url, request.mode === "navigate");
  if (file) {
    if (ownComplete !== false) event.respondWith(fromKeptProgram(request, file));
  }
  else if (PROGRAM.absent.some((path) => url.href === addressOf(path))) event.respondWith(new Response("not part of this program", { status: 404 }));
  else if (PROGRAM.onDemand.some((folder) => url.href.startsWith(addressOf(folder)))) event.respondWith(onDemandFile(request));
});
