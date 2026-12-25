// When a PDF page's selectable text is laid, and when it is taken away: decided here, for all of a document's pages.
// pdf.js's TextLayer makes a span per run of text and measures each one on a canvas. A page of many small fonts (a Chrome
// export of Chinese text: thousands of runs) is seconds of main-thread work, so:
//
// - nothing is built while the view moves (a scroll, a wheel, a finger moving: MOVE_EVENTS), only once it has been still
//   for QUIET_MS;
// - one page at a time, the most wanted first (`priority`), a slice of runs per task: pdf.js reads the page's text from a
//   stream, and the slices are fed to it one by one;
// - the layer is built in a detached element. In the document, every span added made the next `ctx.font` restyle the
//   whole document, which was most of the cost. When built it is moved onto the page, also a slice per task;
// - a layer the user's selection touches is neither taken away nor replaced until the selection leaves it.
//
// A zoom needs nothing here: a layer keeps the type size it was laid at (`--pdf-text-scale`) and the whole of it is scaled
// with the page by a transform (PdfPageBackground.css), so a zoom step restyles no run and lays none out again. The width
// correction pdf.js measured stays right with it, and TextLayer.update is never called.

import { createElement, currentSelection, onSelectionChange } from "../../lib/documentAccess";
import { onDocument, onWindow } from "../../lib/globalEvents";
import type { PdfJsCore } from "../../lib/pdf";
import type { PdfPage } from "./usePdfDocument";

const QUIET_MS = 150;
/** Runs of text laid in one task. */
const SLICE = 60;
const MOVE_EVENTS = ["scroll", "wheel", "touchmove"] as const;

export type TextContent = Awaited<ReturnType<PdfPage["getTextContent"]>>;
type TextLayer = InstanceType<PdfJsCore["TextLayer"]>;

interface TextRequest {
  /** The page's (empty) text layer element. */
  host: HTMLElement;
  /** What the text is of: the same value asked again for a layer still held keeps that layer. */
  of: unknown;
  content(): Promise<TextContent>;
  viewport(): ConstructorParameters<PdfJsCore["TextLayer"]>[0]["viewport"];
  /** Lower first; read at each step, because a page moves between tiers while it waits. */
  priority(): number;
}

export interface TextQueue {
  /** Asks for a page's text. The returned function gives it up: a layer not yet on the page is dropped at once, one on
   *  the page goes as soon as no selection touches it. */
  lay(request: TextRequest): () => void;
}

interface Job {
  request: TextRequest;
  content?: TextContent;
  loading?: boolean;
  build?: { layer: TextLayer; scale: number; container: HTMLElement; feed: ReadableStreamDefaultController<TextContent>; laid: number; done: boolean };
  /** Some of it is on the page. */
  attached?: boolean;
  /** Stops the layer's selection handling; set once all of it is on the page. */
  unbind?: () => void;
}

const selected = (host: HTMLElement) => {
  const selection = currentSelection();
  return !!selection && !selection.isCollapsed && selection.rangeCount > 0 && selection.getRangeAt(0).intersectsNode(host);
};

/** While a text selection is being made the layer's `.endOfContent` covers the layer, so a drag
 *  across blank space keeps selecting instead of jumping (pdf.js's TextLayerBuilder does the same). */
function bindSelecting(container: HTMLElement): () => void {
  const end = createElement("div");
  end.className = "endOfContent";
  container.append(end);
  const reset = () => {
    container.append(end);
    container.classList.remove("selecting");
  };
  const begin = () => container.classList.add("selecting");
  container.addEventListener("pointerdown", begin);
  const stops = [onDocument("pointerup", reset), onWindow("blur", reset), onDocument("keyup", reset)];
  return () => {
    container.removeEventListener("pointerdown", begin);
    for (const stop of stops) stop();
  };
}

export function createTextQueue(core: Pick<PdfJsCore, "TextLayer">): TextQueue {
  const waiting: Job[] = [];
  /** Given up, but a selection still touches them. */
  const held = new Set<Job>();
  let moving = false;
  let still: ReturnType<typeof setTimeout> | undefined;
  let next: ReturnType<typeof setTimeout> | undefined;
  let stopWatching: (() => void) | null = null;
  let stopSelection: (() => void) | null = null;

  const ready = (job: Job) => !job.loading && !(job.build && job.build.laid >= job.content!.items.length && !job.build.done)
    && ![...held].some((other) => other.request.host === job.request.host);

  const moved = () => {
    moving = true;
    clearTimeout(still);
    still = setTimeout(() => { moving = false; pump(); }, QUIET_MS);
  };

  /** The view is watched only while there is text to lay. */
  const watch = () => {
    if (waiting.length === 0) {
      stopWatching?.();
      stopWatching = null;
    } else if (!stopWatching) {
      const stops = MOVE_EVENTS.map((type) => onDocument(type, moved, { capture: true, passive: true }));
      stopWatching = () => { for (const stop of stops) stop(); clearTimeout(still); moving = false; };
      moved(); // a request made in the middle of a scroll waits for it to end
    }
  };

  const pump = () => {
    watch();
    if (next !== undefined || moving || !waiting.some(ready)) return;
    next = setTimeout(() => {
      next = undefined;
      if (!moving) step();
      pump();
    }, 0);
  };

  const drop = (job: Job) => {
    const at = waiting.indexOf(job);
    if (at >= 0) waiting.splice(at, 1);
  };

  /** One task's worth of work on the most wanted page. */
  const step = () => {
    let job: Job | undefined;
    for (const one of waiting) if (ready(one) && (!job || one.request.priority() < job.request.priority())) job = one;
    if (!job) return;
    const current = job;
    const fail = () => { drop(current); pump(); };
    if (!current.content) {
      current.loading = true;
      current.request.content().then((content) => { current.content = content; current.loading = false; pump(); }, fail);
      return;
    }
    const { items, styles, lang } = current.content;
    const build = current.build;
    if (!build) {
      const container = createElement("div");
      let feed!: ReadableStreamDefaultController<TextContent>;
      const source = new ReadableStream<TextContent>({ start(controller) { feed = controller; } });
      const viewport = current.request.viewport();
      const layer = new core.TextLayer({ textContentSource: source, container, viewport });
      const started = { layer, scale: viewport.scale, container, feed, laid: 0, done: false };
      current.build = started;
      layer.render().then(() => { started.done = true; pump(); }, fail);
      if (items.length === 0) feed.close();
    } else if (build.laid < items.length) {
      build.feed.enqueue({ items: items.slice(build.laid, build.laid + SLICE), styles, lang });
      build.laid += SLICE;
      if (build.laid >= items.length) build.feed.close();
    } else {
      attach(current);
    }
  };

  /** Moves the next slice of the built layer onto the page. */
  const attach = (job: Job) => {
    const { host } = job.request;
    const { container, scale } = job.build!;
    if (!job.attached) {
      job.attached = true;
      host.style.cssText = container.style.cssText;
      host.style.setProperty("--pdf-text-scale", String(scale));
      const rotation = container.getAttribute("data-main-rotation");
      if (rotation) host.setAttribute("data-main-rotation", rotation);
    }
    host.append(...Array.from(container.childNodes).splice(0, SLICE)); // a list of nodes, not text
    if (container.firstChild) return;
    drop(job);
    job.unbind = bindSelecting(host);
  };

  const clear = (job: Job) => {
    const { host } = job.request;
    job.unbind?.();
    host.replaceChildren();
    host.removeAttribute("style");
    host.removeAttribute("data-main-rotation");
    host.classList.remove("selecting");
  };

  const selectionMoved = () => {
    for (const job of held) {
      if (job.request.host.isConnected && selected(job.request.host)) continue;
      held.delete(job);
      clear(job);
    }
    if (held.size === 0) { stopSelection?.(); stopSelection = null; }
    pump();
  };

  const giveUp = (job: Job) => () => {
    drop(job);
    if (!job.attached) {
      job.build?.layer.cancel();
    } else if (selected(job.request.host)) {
      held.add(job);
      stopSelection ??= onSelectionChange(selectionMoved);
    } else {
      clear(job);
    }
    pump();
  };

  return {
    lay(request) {
      for (const job of held) {
        if (job.request.host !== request.host || job.request.of !== request.of) continue;
        held.delete(job);
        if (!job.unbind) waiting.push(job); // held half on the page: the rest follows
        pump();
        return giveUp(job);
      }
      const job: Job = { request };
      waiting.push(job);
      pump();
      return giveUp(job);
    },
  };
}
