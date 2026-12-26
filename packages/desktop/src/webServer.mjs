// 視窗載入的網址：同一個 127.0.0.1:埠 同時提供前端靜態檔，並把 /api 與 /health 轉給後端。
// 伺服器版靠 nginx 做同一件事（docker/nginx/nginx.conf）；這裡只做桌面版需要的那一小部分。
// 同源 → 不需要 CORS；瀏覽器端的本機資料（IndexedDB 等）綁在這個 origin，所以埠要盡量固定（desktop.json）。
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { LOOPBACK } from "./ports.mjs";

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
  ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml", ".map": "application/json",
};

/** @typedef {{ everyAnswer: Record<string, string>, headersFor(pathname: string, contentType: string): Record<string, string> }} AppHeaders */

/**
 * App 頁面的內容安全政策（@onden/markdown 的 appCsp.ts，建置成 dist/appCsp.js），從打包進來的後端那份 @onden/markdown 讀：
 * 跟伺服器版 nginx 送的是同一段文字，不在這裡另寫一份。
 * 例：(await loadAppHeaders(serverRoot)).headersFor("/", "text/html; charset=utf-8")
 *   → { "content-security-policy-report-only": "default-src 'self'; …" }；其他路徑或檔案類型 → {}
 * everyAnswer 是每個回應都要帶的安全標頭（同一份檔案的 SECURITY_HEADERS）。
 * @param {string} serverRoot 打包進來的後端（stage/server，或 repo 根目錄：兩者都有 node_modules/@onden/markdown）
 * @returns {Promise<AppHeaders>}
 */
export async function loadAppHeaders(serverRoot) {
  const policy = await import(pathToFileURL(join(serverRoot, "node_modules/@onden/markdown/dist/appCsp.js")).href);
  const { name, value } = policy.appCspHeader();
  return {
    everyAnswer: Object.fromEntries(Object.entries(policy.SECURITY_HEADERS).map(([header, text]) => [header.toLowerCase(), String(text)])),
    headersFor: (pathname, contentType) => (policy.appCspApplies(pathname, contentType) ? { [name.toLowerCase()]: value } : {}),
  };
}

/**
 * @param {{ webRoot: string, webPort: number, backendPort: number, headers: AppHeaders }} options
 * @returns {Promise<import("node:http").Server>}
 */
export function startWebServer({ webRoot, webPort, backendPort, headers }) {
  // DNS rebinding：別的網站把自己的網域指向 127.0.0.1 後，瀏覽器會帶那個網域當 Host。只接受自己的名稱。
  const allowedHosts = new Set([`${LOOPBACK}:${webPort}`, `localhost:${webPort}`]);

  const server = createServer((req, res) => {
    // 先設好，之後任何一條路（檔案、轉給後端、拒絕）的 writeHead 都會帶著；同名的以 writeHead 的為準。
    for (const [header, text] of Object.entries(headers.everyAnswer)) res.setHeader(header, text);
    if (!allowedHosts.has(req.headers.host ?? "")) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end("forbidden host");
      return;
    }
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname.startsWith("/api/") || url.pathname === "/health") {
      proxy(req, res, backendPort);
      return;
    }
    serveStatic(webRoot, url.pathname, req.method ?? "GET", res, headers).catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
      else res.destroy();
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(webPort, LOOPBACK, () => resolve(server));
  });
}

/** @param {import("node:http").IncomingMessage} req @param {import("node:http").ServerResponse} res @param {number} backendPort */
function proxy(req, res, backendPort) {
  // 後端的登入限速信任 X-Real-IP（authClientIp.ts）：用戶端自帶的值不能通過。
  const headers = { ...req.headers, "x-real-ip": LOOPBACK, "x-forwarded-for": LOOPBACK };
  const upstream = httpRequest({ host: LOOPBACK, port: backendPort, method: req.method, path: req.url, headers }, (upRes) => {
    res.writeHead(upRes.statusCode ?? 502, upRes.headers);
    upRes.pipe(res); // 直接接管：SSE（/api/events/stream）不能被緩衝
  });
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "backend_unavailable" }));
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
}

/** @param {string} webRoot @param {string} pathname @param {string} method @param {import("node:http").ServerResponse} res @param {AppHeaders} headers */
async function serveStatic(webRoot, pathname, method, res, headers) {
  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  const safe = normalize(decoded).replace(/^([/\\])+/, "");
  const file = join(webRoot, safe);
  if (file !== webRoot && !file.startsWith(webRoot + sep)) {
    res.writeHead(403).end();
    return;
  }
  let target = file;
  let info = await stat(target).catch(() => null);
  if (info?.isDirectory()) {
    target = join(file, "index.html");
    info = await stat(target).catch(() => null);
  }
  // 沒有副檔名的路徑是 App 內的畫面（/n/…），交給單頁應用；有副檔名卻不存在就是真的 404。
  if (!info?.isFile()) {
    if (extname(safe) !== "") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("not found");
      return;
    }
    target = join(webRoot, "index.html");
    info = await stat(target);
  }
  const hashed = pathname.startsWith("/_astro/");
  const contentType = MIME[/** @type {keyof typeof MIME} */ (extname(target).toLowerCase())] ?? "application/octet-stream";
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": info.size,
    "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    "x-frame-options": "DENY",
    ...headers.headersFor(pathname, contentType),
  });
  if (method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(target).on("error", () => res.destroy()).pipe(res);
}
