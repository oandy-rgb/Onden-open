// The one place a mermaid diagram is drawn (the app's renderer, the published site's SiteDiagrams.astro, and the
// layouts made at publish time). A caller hands in source and a theme and gets an <svg> that loads nothing from
// outside, or null. The source is untrusted: an AI may have copied it from a note that asks for words to be sent out.
//
// - Mermaid runs in a hidden frame whose Content-Security-Policy allows no request but its own script: what a diagram
//   asks for while it is laid out (themeCSS url(), a node's img:, an <img> in a label) is refused by the browser, and
//   nothing mermaid leaves behind reaches the page.
// - The finished drawing is stripped of every outside reference before it becomes an element of this page.
// - Mermaid has one global configuration, so drawings happen one at a time.

import mermaidAsset from "mermaid/dist/mermaid.min.js?url";
import { pictureWithoutOutsideLoads } from "./diagramPicture";
import { registerModuleState } from "./moduleState";

type Mermaid = typeof import("mermaid").default;

type DrawOptions = {
  theme: "light" | "dark";
  /** Labels as SVG text, not HTML: what the publish-time layout can read back. */
  plainLabels?: boolean;
  /** A drawing not done by then counts as failed. */
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 20_000;
/** An `%%{init}%%` directive or a front matter block. */
const OWN_CONFIGURATION = /%%\s*\{|^\s*---/;

/** The picture of `source`, or null when it cannot be drawn. Never throws. */
export function drawDiagram(source: string, options: DrawOptions): Promise<SVGSVGElement | null> {
  const turn = shared.queue.then(() => drawNow(source, options));
  shared.queue = turn;
  return turn;
}

const shared: { queue: Promise<unknown>; frame: Promise<HTMLIFrameElement> | null; drawn: number } = {
  queue: Promise.resolve(), frame: null, drawn: 0,
};

registerModuleState({
  name: "drawDiagram", scope: "page",
  clear: () => { dropFrame(); shared.queue = Promise.resolve(); },
});

async function drawNow(source: string, { theme, plainLabels, timeoutMs = DEFAULT_TIMEOUT_MS }: DrawOptions): Promise<SVGSVGElement | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let clean = !OWN_CONFIGURATION.test(source);
  try {
    const frame = await openFrame();
    const mermaid = (frame.contentWindow as unknown as { mermaid: Mermaid }).mermaid;
    // A gantt chart takes its width from the page it is drawn in.
    frame.style.width = "100%";
    mermaid.initialize({
      startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true,
      theme: theme === "dark" ? "dark" : "default",
      ...(plainLabels ? { htmlLabels: false, flowchart: { htmlLabels: false } } : {}),
    });
    const id = `mermaid-${++shared.drawn}`; // the drawing's styles are scoped to it: unique on the page
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), timeoutMs); });
    const { svg } = await Promise.race([mermaid.render(id, source), late]);
    return pictureWithoutOutsideLoads(svg);
  } catch {
    clean = false;
    return null;
  } finally {
    clearTimeout(timer);
    // A drawing that failed (or is still running), or that brought its own configuration, can leave mermaid's
    // globals changed for the next one (seen: every later diagram failing). The next one starts with a new frame.
    if (!clean) dropFrame();
  }
}

function dropFrame(): void {
  void shared.frame?.then((frame) => frame.remove(), () => {});
  shared.frame = null;
}

/** Where the built mermaid file is: beside this module's own file, so that a static copy of the site served from a
 *  sub-folder finds it too. The dev server serves it from where it says. */
function mermaidScriptUrl(): string {
  const beside = import.meta.env.DEV ? mermaidAsset : mermaidAsset.slice(mermaidAsset.lastIndexOf("/") + 1);
  return new URL(beside, import.meta.env.DEV ? document.baseURI : import.meta.url).href;
}

async function openFrame(): Promise<HTMLIFrameElement> {
  const open = await shared.frame?.catch(() => null);
  if (open?.isConnected) return open;
  return (shared.frame = new Promise((resolve, reject) => {
    const src = mermaidScriptUrl();
    const policy = `default-src 'none'; script-src ${src}; style-src 'unsafe-inline'; img-src data:; font-src data:`;
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.dataset.diagramFrame = "";
    frame.style.cssText = "position:absolute;left:-10000px;top:0;width:100%;height:100%;visibility:hidden;border:0";
    frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><script src="${src}"></script>`;
    frame.addEventListener("load", () => {
      if ((frame.contentWindow as unknown as { mermaid?: Mermaid } | null)?.mermaid) return resolve(frame);
      frame.remove(); // the script did not arrive (offline): the next drawing tries again
      reject(new Error("mermaid did not load"));
    });
    document.body.append(frame);
  }));
}
