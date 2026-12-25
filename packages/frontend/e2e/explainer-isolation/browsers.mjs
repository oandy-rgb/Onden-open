// Three real browsers behind one tiny interface: { goto, run, click, close }.
// Chromium comes from Playwright. Firefox and WebKitGTK are driven through W3C WebDriver (geckodriver,
// WebKitWebDriver), so the probe also runs where Playwright's own builds cannot be downloaded.
// GECKODRIVER, FIREFOX_BIN and WEBKIT_DRIVER name the programs; run WebKit under xvfb-run.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function playwright(name, options) {
  const browser = await require("playwright")[name].launch(options);
  const context = await browser.newContext();
  const page = await context.newPage();
  let popups = 0;
  context.on("page", () => { popups += 1; });
  page.on("download", () => { popups += 1; });
  return {
    version: browser.version(),
    goto: (url) => page.goto(url),
    run: (expression) => page.evaluate(expression),
    click: (selector) => page.click(selector),
    windows: async () => popups,
    close: () => browser.close(),
  };
}

async function webdriver(program, args, capabilities, port) {
  const driver = spawn(program, args(port), { stdio: "ignore" });
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, path, body) => {
    const response = await fetch(base + path, { method, body: body && JSON.stringify(body), headers: { "content-type": "application/json" } });
    const json = await response.json();
    if (!response.ok) throw new Error(`${path}: ${json.value?.message ?? response.status}`);
    return json.value;
  };
  for (let i = 0; i < 100; i += 1) {
    try { await call("GET", "/status"); break; } catch { await sleep(100); }
  }
  const session = await call("POST", "/session", { capabilities: { alwaysMatch: capabilities } });
  const at = `/session/${session.sessionId}`;
  await call("POST", `${at}/timeouts`, { script: 120_000 });
  return {
    version: session.capabilities.browserVersion,
    goto: (url) => call("POST", `${at}/url`, { url }),
    run: (expression) => call("POST", `${at}/execute/sync`, { script: `return (${expression});`, args: [] }),
    click: async (selector) => {
      const found = await call("POST", `${at}/element`, { using: "css selector", value: selector });
      await call("POST", `${at}/element/${Object.values(found)[0]}/click`, {});
    },
    windows: async () => (await call("GET", `${at}/window/handles`)).length - 1,
    close: async () => {
      await call("DELETE", at).catch(() => {});
      driver.kill();
    },
  };
}

// PLAYWRIGHT_BUILDS=1 (inside the mcr.microsoft.com/playwright image): Firefox and WebKit are Playwright's own builds too.
const own = process.env.PLAYWRIGHT_BUILDS === "1";

export const BROWSERS = {
  // The full browser ("new headless"), not the headless shell: the shell does not give frames their own processes.
  chromium: () => playwright("chromium", { channel: "chromium", args: (process.env.CHROMIUM_ARGS ?? "").split(" ").filter(Boolean) }),
  firefox: () => own ? playwright("firefox") : webdriver(
    process.env.GECKODRIVER ?? "geckodriver",
    (port) => ["--port", String(port)],
    { browserName: "firefox", "moz:firefoxOptions": { args: ["-headless"], binary: process.env.FIREFOX_BIN, prefs: { "media.navigator.permission.disabled": false } } },
    4555,
  ),
  webkit: () => own ? playwright("webkit") : webdriver(
    process.env.WEBKIT_DRIVER ?? "WebKitWebDriver",
    (port) => [`--port=${port}`],
    { "webkitgtk:browserOptions": { args: ["--automation"] } },
    4556,
  ),
};
