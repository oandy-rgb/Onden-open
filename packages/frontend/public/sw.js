// Onden service worker — keeps the app openable offline.
//
// What it caches, and why each rule is safe:
//   - "/" (the app shell): a page this device has run, so its code files went
//     through this worker and are cached: the offline shell can always start.
//     A page the server sends that differs from the shell waits beside it
//     (PENDING_SHELL) until a page that runs says it loaded every code file the
//     waiting page names (the "remember" message with `ran`,
//     src/components/workspace/bootHooks.ts): only then is it the shell. A page
//     that arrived right before the connection dropped, or after the old shell
//     was already shown on a slow network, would name files this device never
//     fetched. It must not be later than the build writing the local copy: a
//     build refuses a copy written by a newer sync protocol
//     (src/lib/localDbSchema.ts refuseCopyFromNewerBuild), so an older shell
//     left beside a newer copy shows no notes offline. So the page says it
//     before its workspace mounts, once the notes screen's code and the local
//     database worker are loaded (not the board's), and waits for the answer
//     (the message's port) before it opens the copy. The very first shell has nothing to wait beside and is stored at
//     once. The page request goes to the
//     server first, sent with cache "no-cache": the browser's HTTP cache may
//     answer only after the server confirmed it (304). A history navigation
//     (back/forward, and a phone restoring a PWA it had closed) is otherwise
//     answered from the HTTP cache's old copy without asking the server at all,
//     and that old copy then replaced the offline shell: measured 2026-11-23
//     (e2e/fullstack/offlineShell.spec.ts), the reason a phone kept opening
//     builds from before a deploy for a day. A new page comes only from
//     there: never from the install of an updated worker or handed over by a
//     page. After a deploy the
//     next opening that reaches the server brings the new page (an open workspace
//     only offers the reload, src/lib/buildVersion.ts; a loading screen reloads
//     once by itself, src/components/BootWatchdog.tsx).
//     Opening the app waits NETWORK_WAIT_MS for the network like a static file
//     (below), then opens the cached shell: on a network that never answers
//     (Wi-Fi off with a VPN still up) the page itself waited 129 s for the
//     connection to time out (2026-12-06, on a tablet). The shell's chunks are
//     cached, and a newer build is noticed after start (lib/buildVersion.ts).
//     While a newer page waits beside the shell the wait is NEW_BUILD_WAIT_MS,
//     so a network that is only slow still gets the new build to run.
//     A gateway's 502/503/504 (the server behind it is down or restarting) is
//     no answer either: the shell or the cached static file is used.
//     Other pages (/site/*) still wait: the shell is not their content.
//   - /_astro/* (hashed build files): cache-first, stored on first fetch. A
//     hashed name never changes content, so a cached copy is never stale; a
//     NEW build's chunk is simply a cache miss that goes to the network. (The
//     old "cache-first broke lazy imports" problem was a miss that never fell
//     back to the network; here a miss always does.) A miss is read to the end before the page gets it (see below).
//     The text recognition files (/ocr/<version>/*) are kept the same way: their
//     folder is the version, so a cached copy is never stale. So are the files
//     pdf.js decodes scans and reads fonts' character maps with (/pdfjs/<version>/*).
//   - the local database engine (/sql.js/*.wasm), fonts, icons, manifest:
//     network-first with the cached copy as the offline fallback. They are not
//     hashed, so serving a cached copy while online could pair an old wasm with
//     a new worker; offline, the last good copy is the only way the local
//     database (and so the note list) can start at all. A network that does not
//     answer within NETWORK_WAIT_MS counts as offline when a cached copy
//     exists: on a Wi-Fi with no route out, a request waits for the connection
//     to time out (many seconds to minutes), and the local copy's worker waited
//     that long for its wasm before it could open (2026-12-04, on a tablet).
//     The trade: a server slower than that right after a deploy that changed
//     the wasm can pair the old copy with the new worker for one load.
//   - /api/* and non-GET: never touched (the app has its own offline queue).
// The browser HTTP cache is not enough offline: max-age=0 files (wasm, fonts)
// are revalidated and fail without a network, and it is not covered by the
// app's persistent-storage grant, so it can be evicted while Cache Storage is
// kept. Measured 2026-10-19: an offline reload had no wasm, so the local DB
// never started and the note list stayed empty.
//
// Bump CACHE when these semantics change: activate drops the older
// "onden-v*" caches only (other caches, such as a share inbox, are not ours).
// Not bumped for "the shell changes only on an opening that reached the server": the shell a device already holds is a
// build it ran, so it must stay (dropping it would leave a device that next opens offline with no page at all).
//
// A broken worker is fixed by deploying a fixed sw.js: the browser compares /sw.js with the server on every opening,
// past this file's fetch handler and the HTTP cache, so a deploy always replaces this worker (its shell follows the
// next opening that reaches the server, see the top). Never
// remove sw.js from the server (a 404 keeps the old worker). How, and what cannot be rescued:
// docs/agents/decisions-core-sync.md 「壞掉的 service worker 怎麼自救」.

// A device that keeps its own copy of the notes runs another program, served beside this one with a worker of its own
// (src/lib/deviceMode.ts and src/lib/ownCopyHandoff.ts have the same two values). Its choice is that the cache OWN_COPY exists.
const OWN_COPY = "onden-own-copy";
const OWN_COPY_PATH = "/own/";
// The browser version's page that sets the own copy up, before there is a choice (src/lib/deviceMode.ts KEEP_PARAM): left to the network.
const KEEP_PARAM = "keep";
// The addresses that open a program. This worker sees the second only while the other program's own worker is not installed.
const APP_ADDRESSES = new Set(["/", "/own", OWN_COPY_PATH, "/own/index.html"]);

const CACHE = "onden-v5";
const OFFLINE_URL = "/";
// The newest page the server sent that has not run here yet (see the top).
const PENDING_SHELL = "/?pending-shell";
// 「分享 → Onden」 (manifest share_target, POST multipart): the shared form
// waits here until the signed-in workspace takes it
// (src/lib/share/shareInbox.ts, INBOX_CACHE — keep the names in sync).
const SHARE_INBOX = "onden-share-inbox";
const SHARE_ACTION = "/share-target";
// Copies of viewed PDFs (src/lib/keptPdfSpace.ts, KEPT_PDF_CACHE — keep the names in sync).
const KEPT_PDFS = "onden-pdf-v1";
const PRECACHE = ["/sql.js/sql-wasm-browser.wasm", "/manifest.webmanifest", "/favicon.svg"];
// Hashed files from older builds pile up across deploys; past this many the
// oldest are dropped (Cache Storage keeps insertion order). One session loads
// well under 100 code files; the headroom is for font slices (/_astro/*.woff2).
const MAX_HASHED_ENTRIES = 1000;
// How long the app shell or a static file waits for the network before the cached copy is used (see above). A response
// that arrives later still refreshes the cache.
const NETWORK_WAIT_MS = 4000;
const NEW_BUILD_WAIT_MS = 30000;
// What a proxy answers for a server that is down or restarting (src/lib/data/writeErrors.ts GATEWAY_DOWN).
const GATEWAY_DOWN = new Set([502, 503, 504]);

function isHashedAsset(url) {
  // The text recognition files (/ocr/<tesseract.js version>/…) and pdf.js's (/pdfjs/<version>/…) are named by their version
  // (scripts/servedFiles.mjs): never stale either.
  return url.pathname.startsWith("/_astro/") || url.pathname.startsWith("/ocr/") || url.pathname.startsWith("/pdfjs/");
}

function isStaticAsset(url) {
  return url.pathname.startsWith("/sql.js/") || url.pathname.startsWith("/fonts/")
    || url.pathname === "/manifest.webmanifest" || url.pathname === "/favicon.svg"
    || /^\/icon-\d+\.png$/.test(url.pathname) || url.pathname === "/pdf.worker.min.mjs";
}

// Best-effort: a full cache or a partial (206) response must not fail the fetch.
async function store(request, response) {
  if (!response || response.status !== 200 || response.type === "opaque") return;
  try {
    const cache = await caches.open(CACHE);
    await cache.put(request, response);
    // A device that chose its own copy keeps none of these. Asked after the put: the page being left may still be saving
    // when "/" is sent to the other program, and the choice is made before that redirect deletes the cache.
    if (await caches.has(OWN_COPY)) await caches.delete(CACHE);
  } catch { /* quota or an uncacheable response: keep serving from the network */ }
}

// A first install has no shell yet: the page that registered this worker is the server's page now, and the page lists
// its files right after (remember, below), so this build is the one the device runs. An installed worker that is being
// replaced keeps the shell it has (see the top). "no-cache": the HTTP cache may only answer what the server confirmed.
async function seedShell() {
  try {
    const cache = await caches.open(CACHE);
    if (await cache.match(OFFLINE_URL)) return;
    const response = await fetch(OFFLINE_URL, { cache: "no-cache", credentials: "same-origin" });
    if (response.ok && !response.redirected) await store(OFFLINE_URL, response);
  } catch { /* offline: the first navigation stores it */ }
}

// The server's page for the app: the shell at once when there is none, otherwise it waits to be run (see the top).
async function keepNewPage(response) {
  try {
    const cache = await caches.open(CACHE);
    const shell = await cache.match(OFFLINE_URL);
    if (!shell) await store(OFFLINE_URL, response);
    else if ((await shell.text()) === (await response.clone().text())) await cache.delete(PENDING_SHELL);
    else await store(PENDING_SHELL, response);
  } catch { /* quota: the shell stays as it is */ }
}

// A page that is up says which files it loaded: the waiting page becomes the shell when every build file it names is
// among them and cached (an older page still open names its own files, not these).
async function promoteShell(urls) {
  const cache = await caches.open(CACHE);
  const pending = await cache.match(PENDING_SHELL);
  if (!pending) return;
  const loaded = new Set(urls);
  const named = (await pending.clone().text()).match(/\/_astro\/[^"'\s)<>]+/g) ?? [];
  for (const path of named) {
    const url = new URL(path, self.location.origin).href;
    if (!loaded.has(url) || !(await cache.match(url))) return;
  }
  await store(OFFLINE_URL, pending);
  await cache.delete(PENDING_SHELL);
}

async function trimHashed() {
  const cache = await caches.open(CACHE);
  const hashed = (await cache.keys()).filter((req) => isHashedAsset(new URL(req.url)));
  const excess = hashed.length - MAX_HASHED_ENTRIES;
  for (let i = 0; i < excess; i++) await cache.delete(hashed[i]);
}

// The first visit loads the app before this worker controls the page, so
// none of those files went through the fetch handler. The page then lists
// what it loaded (src/pages/index.astro) and the cacheable ones are stored
// here, so even a first visit followed by going offline can reload.
async function remember(urls) {
  const cache = await caches.open(CACHE);
  for (const raw of urls.slice(0, 300)) {
    let url;
    try { url = new URL(raw); } catch { continue; }
    if (url.origin !== self.location.origin || !(isHashedAsset(url) || isStaticAsset(url))) continue;
    if (await cache.match(url.href)) continue;
    try { await store(url.href, await fetch(url.href)); } catch { /* offline again: next launch */ }
  }
  await trimHashed();
}

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "remember" || !Array.isArray(data.urls)) return;
  event.waitUntil(remember(data.urls)
    .then(() => (data.ran === true ? promoteShell(data.urls) : undefined))
    .catch(() => {})
    .then(() => event.ports?.[0]?.postMessage("done")));
});

self.addEventListener("install", (event) => {
  // Each file on its own: one missing file must not leave the shell uncached.
  event.waitUntil(Promise.all([
    seedShell(),
    ...PRECACHE.map((url) => fetch(url).then((response) => store(url, response)).catch(() => {})),
  ]));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      // Only our own versioned caches: the share inbox (shares not yet
      // captured) does not match and is never wiped.
      Promise.all(keys.filter((k) => /^onden-v\d+$/.test(k) && k !== CACHE).map((k) => caches.delete(k))),
    ),
  );
  self.clients.claim();
});

// Stash the shared form and send the window to the app, which opens quick
// capture with it — after the login gate if the share cold-started the app.
// 303 so the browser follows with a GET. A form that cannot be read still
// opens capture (empty) rather than an error page.
// Entry by entry, then the cache: Chromium frees no room for a deleted cache while a page holds a handle to it
// (as dropKeptPdfs in src/lib/keptPdfSpace.ts).
async function dropKeptPdfs() {
  const kept = await caches.open(KEPT_PDFS);
  await Promise.all((await kept.keys()).map((request) => kept.delete(request)));
  await caches.delete(KEPT_PDFS);
}

async function receiveShare(request) {
  try {
    const form = await request.formData();
    const cache = await caches.open(SHARE_INBOX);
    const key = new URL(`${SHARE_ACTION}/${Date.now()}-${Math.random().toString(36).slice(2)}`, self.location.origin);
    const keep = () => cache.put(new Request(key.href), new Response(form));
    // Out of room: the kept PDFs are copies, what was shared exists nowhere else.
    await keep().catch(async () => { await dropKeptPdfs(); await keep(); });
  } catch {
    // fall through to the capture sheet
  }
  return Response.redirect(new URL("/?capture=1", self.location.origin).href, 303);
}

// The network's answer, or the cached copy (`cacheKey`) once the network failed, only the gateway answered, or it
// kept the page waiting `waitMs`. Without a cached copy the network is waited for as long as it takes.
async function networkOrCached(cacheKey, network, waitMs = NETWORK_WAIT_MS) {
  let timer;
  const slow = new Promise((resolve) => { timer = setTimeout(() => resolve("slow"), waitMs); });
  try {
    const first = await Promise.race([network, slow]);
    if (first !== "slow") return (GATEWAY_DOWN.has(first.status) ? await caches.match(cacheKey) : undefined) ?? first;
    const cached = await caches.match(cacheKey);
    return cached ?? await network;
  } catch {
    return (await caches.match(cacheKey)) ?? Response.error();
  } finally {
    clearTimeout(timer);
  }
}

// Navigation: the server first (never the HTTP cache's unconfirmed copy, see the top) with the offline shell as the
// fallback. Only the app's own page refreshes the shell copy (not /site/* pages).
function openPage(event) {
  const { request } = event;
  const isApp = new URL(request.url).pathname === OFFLINE_URL;
  const network = fetch(new Request(request, { cache: "no-cache" })).then((response) => {
    if (isApp && response.ok) {
      const copy = response.clone();
      event.waitUntil(keepNewPage(copy));
    }
    return response;
  });
  if (!isApp) return network.catch(() => caches.match(OFFLINE_URL).then((r) => r ?? Response.error()));
  event.waitUntil(network.catch(() => {}));
  return caches.match(PENDING_SHELL).then((waiting) =>
    networkOrCached(OFFLINE_URL, network, waiting ? NEW_BUILD_WAIT_MS : NETWORK_WAIT_MS));
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method === "POST" && url.origin === self.location.origin && url.pathname === SHARE_ACTION) {
    event.respondWith(receiveShare(request));
    return;
  }

  // Never intercept API calls, non-GET, or other origins.
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate" && APP_ADDRESSES.has(url.pathname)) {
    event.respondWith(caches.has(OWN_COPY).then((own) => {
      const chosen = own ? OWN_COPY_PATH : OFFLINE_URL;
      if (!own && url.pathname === OWN_COPY_PATH && url.searchParams.has(KEEP_PARAM)) return fetch(request);
      if (url.pathname !== chosen) {
        // The files kept for the server page are not left behind: coming back takes the server, which sends them again.
        if (own) event.waitUntil(caches.delete(CACHE));
        return Response.redirect(new URL(chosen + url.search, self.location.origin).href, 302);
      }
      // The other program keeps its own files: nothing of it is kept or answered here.
      return own ? fetch(request) : openPage(event);
    }));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(openPage(event));
    return;
  }

  if (isHashedAsset(url)) {
    event.respondWith(
      caches.match(request).then((cached) => cached ?? fetch(request).then(async (response) => {
        if (!response.ok) return response;
        // The whole file first, then one copy each. Cloning the arriving response (one branch to the page, one to the
        // cache) made Chromium drop the page's request now and then, and a lost file is an error screen.
        const whole = new Response(await response.arrayBuffer(), response);
        const copy = whole.clone();
        event.waitUntil(store(request, copy).then(trimHashed).catch(() => {}));
        return whole;
      })).catch(() => Response.error()),
    );
    return;
  }

  if (isStaticAsset(url)) {
    const network = fetch(request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        event.waitUntil(store(request, copy));
      }
      return response;
    });
    event.waitUntil(network.catch(() => {}));
    event.respondWith(networkOrCached(request, network));
    return;
  }

  // Everything else: network-first, any cached copy as the offline fallback.
  event.respondWith(
    fetch(request).catch(() => caches.match(request).then((r) => r ?? Response.error())),
  );
});

// --- Due-soon reminders (busy-parent #2) ---------------------------------
// The in-app hook (useDueSoonNotifications) shows reminders via
// reg.showNotification while the tab is open; the server sends a Web Push for
// the same moment when it is not (backend modules/tasks/pushReminders.ts). Both
// land through the same shape: `tag` is `remind:<task>:<moment>` on both sides,
// so a moment already shown by the open app is replaced, not doubled. These two
// handlers make a notification CLICKABLE (open the task's note) and render a push.

function openTask(data) {
  const url = (data && data.url) || OFFLINE_URL;
  return self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    // Focus an existing tab and ask it to navigate, instead of spawning a new
    // one — the SPA owns its own routing via the URL search params.
    for (const client of clients) {
      if ("focus" in client) {
        client.postMessage({ type: "open-task", url, nodeId: data && data.nodeId, taskId: data && data.taskId });
        return client.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(url);
    return undefined;
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openTask(event.notification.data || {}));
});

self.addEventListener("push", (event) => {
  // Payload (backend reminderPayload): { title: task title, body: time, tag, data }.
  // Never note text. Rendered with the shape the in-app path uses so
  // notificationclick works the same.
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = {}; }
  const title = payload.title || "Onden reminder";
  const options = {
    body: payload.body || "",
    icon: "/favicon.svg",
    badge: "/favicon.svg",
    tag: payload.tag,
    data: payload.data || (payload.nodeId ? { nodeId: payload.nodeId, url: `/?view=notes&node=${payload.nodeId}` } : {}),
  };
  event.waitUntil(self.registration.showNotification(title, options));
});
