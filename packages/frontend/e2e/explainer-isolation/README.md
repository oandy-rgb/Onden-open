# Explainer isolation probes

The measurements behind
[explainer-block-2026-12-24.md](../../../../docs/architecture/proposals/explainer-block-2026-12-24.md):
what each way of isolating a small program really blocks, and whether a loop freezes the page, in real
Chromium, Firefox and WebKitGTK. They print what they saw; run them by hand when the design or the
interpreter changes.

```sh
# Firefox and geckodriver: any build (this was run with conda-forge's). WebKit: apt install webkit2gtk-driver xvfb
export GECKODRIVER=/path/to/geckodriver FIREFOX_BIN=/path/to/firefox
export NODE_PATH=/path/to/node_modules   # where `playwright` is (Chromium)
xvfb-run -a node iframe-probe.mjs chromium firefox webkit       # designs A to C
xvfb-run -a node interpreter-probe.mjs chromium firefox webkit  # design D (shipped): bundles the app's own worker
NO_CSP=1 xvfb-run -a node interpreter-probe.mjs chromium        # the same without the app's CSP: the interpreter alone
```

Without drivers, run it inside `mcr.microsoft.com/playwright:v1.60.0-noble` with `PLAYWRIGHT_BUILDS=1`. The interpreter
probe exits 1 when a program read the page's secret or reached the outside server.

The "app" is `127.0.0.1`, the outside world is `localhost` and a UDP port; anything they receive is a leak.
Chromium is Playwright's full build: the headless shell does not give sandboxed frames their own process.
