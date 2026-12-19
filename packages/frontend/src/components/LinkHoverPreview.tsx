import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { cutToGraphemes, headingFragment, stripFrontmatter, stripLineMarker } from "@onden/markdown";
import { NotePreview } from "./markdownSurfaces";
import { Popover, usePopover } from "./ui";
import { embedSource } from "../lib/embedSources";
import { previewKey } from "../lib/editorLinkFollow";
import type { HoverTarget, LinkHoverSink } from "../lib/editorLinkHover";
import { createHoverController, type HoverController } from "../lib/linkHoverPreview";
import { LINK_PREVIEW_SELECTOR, previewTargetOfElement, watchScrolls } from "../lib/linkPreviewAttrs";
import { useT } from "../lib/i18n";
import { nodeIndexOf } from "../lib/nodeIndex";
import type { WikilinkNode } from "../lib/wikilinks";
import "./LinkHoverPreview.css";

// The hover preview of a [[link]] to another note: one window, drawn by NotePreview from the same notes an embed reads
// (lib/embedSources), for a mouse or a pen only and read-only. The rules of when it opens and closes are
// lib/linkHoverPreview; the editor reports its links through lib/editorLinkHover, the reading view's links are found
// by useDomLinkHover. A link inside the window previews once more (two windows at most); clicking one opens the note
// as a click anywhere does and closes the previews. The window hangs at a fixed point, so when what its link sits in
// scrolls (the page for the first window, the first window for the second) the link moves away and the window closes.

type OpenWikilink = (label: string, targetId: string | null, blockId?: string) => void;
type Context = {
  nodes: readonly (WikilinkNode & { markdown?: string; body_len?: number })[];
  onOpenWikilink: OpenWikilink;
};

const GAP = 6;
const CARD_CLASS = "link-preview";

/** One preview level: the window to render (`surface`) and what feeds it (`sink`). `parent`: the window this one opens
 *  from, and `host` its element (where this level's links are drawn). */
type Nesting = { depth?: number; parent?: HoverController<HoverTarget>; host?: RefObject<HTMLElement | null> };
export function useLinkHover(ctx: Context & Nesting): { sink: LinkHoverSink; surface: ReactNode } {
  const { depth = 1, parent, host } = ctx;
  const [shown, setShown] = useState<HoverTarget | null>(null);
  const [controller] = useState(() => createHoverController<HoverTarget>({ depth, show: (l) => setShown(l.target), hide: () => setShown(null) }));
  useEffect(() => () => controller.dispose(), [controller]);
  const latest = useRef(ctx);
  useEffect(() => { latest.current = ctx; });
  const sink = useMemo<LinkHoverSink>(() => ({
    over: (e, link) => controller.overLink(e, link),
    leave: (e) => controller.leaveLink(e),
    press: (e) => controller.press(e),
    dismiss: () => controller.dismiss(),
  }), [controller]);
  const open = useMemo<OpenWikilink>(() => (label, id, block) => { controller.dismiss(); latest.current.onOpenWikilink(label, id, block); }, [controller]);
  const surface = shown && (
    <LinkPreviewWindow key={`${previewKey(shown.preview)}`} target={shown} depth={depth} controller={controller} parent={parent} host={host}
      nodes={ctx.nodes} onOpenWikilink={open} />
  );
  return { sink, surface };
}

/** Feeds `sink` from the links MarkdownRenderer drew inside `ref` (they carry their target: lib/linkPreviewAttrs). A link to
 *  `selfId`, the note being read, shows nothing. */
export function useDomLinkHover(ref: RefObject<HTMLElement | null>, sink: LinkHoverSink, selfId: string | undefined, ready = true): void {
  useEffect(() => {
    const root = ref.current;
    if (!root || !ready) return;
    let current: Element | null = null;
    const linkOf = (e: Event) => (e.target instanceof Element ? e.target.closest(LINK_PREVIEW_SELECTOR) : null);
    const leave = (e: PointerEvent) => { if (current) { current = null; sink.leave(e); } };
    const move = (e: PointerEvent) => {
      const el = linkOf(e);
      const preview = el ? previewTargetOfElement(el) : null;
      if (!el || !preview || preview.noteId === selfId) { leave(e); return; }
      current = el;
      const r = el.getClientRects()[0] ?? el.getBoundingClientRect();
      sink.over(e, { key: previewKey(preview), target: { preview, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } } });
    };
    const down = (e: PointerEvent) => sink.press(e);
    root.addEventListener("pointermove", move);
    root.addEventListener("pointerleave", leave);
    root.addEventListener("pointerdown", down);
    return () => {
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerleave", leave);
      root.removeEventListener("pointerdown", down);
    };
  }, [ref, sink, selfId, ready]);
}

function LinkPreviewWindow({ target, depth, controller, parent, host, nodes, onOpenWikilink }: {
  target: HoverTarget; depth: number; controller: HoverController<HoverTarget>; parent?: HoverController<HoverTarget>;
  host?: RefObject<HTMLElement | null>; nodes: Context["nodes"]; onOpenWikilink: OpenWikilink;
}) {
  const t = useT();
  const { preview, rect } = target;
  const node = nodeIndexOf(nodes).get(preview.noteId);
  const [markdown, setMarkdown] = useState<string | null>(null);
  useEffect(() => {
    if (!node) { controller.dismiss(); return; }
    let live = true;
    void embedSource(node).then((source) => {
      if (!live) return;
      if (source.ok) setMarkdown(source.markdown); else controller.dismiss();
    });
    return () => { live = false; };
  }, [node, controller]);

  const popover = usePopover<HTMLElement>({
    open: markdown !== null,
    onClose: () => controller.dismiss(),
    at: { x: rect.left, y: rect.bottom + GAP, lineTop: rect.top - GAP },
    keepFocus: true,
  });

  // The window is its own surface in the page: moving onto it keeps it, leaving it closes it (and the window it opened from).
  useEffect(() => {
    const el = popover.popup.current;
    if (!el) return;
    const over = (e: PointerEvent) => { controller.overCard(e); parent?.overCard(e); };
    const leave = (e: PointerEvent) => { controller.leaveCard(e); parent?.leaveCard(e); };
    el.addEventListener("pointerenter", over);
    el.addEventListener("pointermove", over);
    el.addEventListener("pointerleave", leave);
    return () => {
      el.removeEventListener("pointerenter", over);
      el.removeEventListener("pointermove", over);
      el.removeEventListener("pointerleave", leave);
    };
  }, [popover.popup, controller, parent, markdown]);

  // What the link sits in scrolled: the page outside every preview window, or the window this one opens from. Scrolling
  // inside this window (or one opened from it) keeps it.
  useEffect(() => watchScrolls((scrolled) => {
    const inPreview = scrolled instanceof Element && scrolled.closest(`.${CARD_CLASS}`) !== null;
    const inHost = scrolled instanceof Node && !!host?.current?.contains(scrolled);
    if (!inPreview || inHost) controller.dismiss();
  }), [controller, host]);

  useScrollToPart(popover.popup, markdown, preview);

  const body = useRef<HTMLDivElement>(null);
  const from = useMemo(() => (node ? { id: node.id, space_id: node.space_id } : null), [node]);
  const nested = useLinkHover({ nodes, onOpenWikilink, depth: depth + 1, parent: controller, host: popover.popup });
  useDomLinkHover(body, nested.sink, node?.id, markdown !== null);

  const shownText = useMemo(() => (markdown === null ? "" : stripFrontmatter(markdown)), [markdown]);
  if (!node || markdown === null) return null;
  return (
    <>
      <Popover popover={popover} label={t("Linked note preview")} role="group" className={CARD_CLASS}>
        <div ref={body} className="link-preview-body">
          <NotePreview nodes={nodes as WikilinkNode[]} from={from} onNavigate={onOpenWikilink}>{shownText}</NotePreview>
        </div>
      </Popover>
      {nested.surface}
    </>
  );
}

/** Scrolls the window to the heading, paragraph or part the link names; a part that is not found leaves the top. */
function useScrollToPart(popup: RefObject<HTMLDivElement | null>, markdown: string | null, link: HoverTarget["preview"]): void {
  useEffect(() => {
    if (markdown === null) return;
    let tries = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = () => {
      const box = popup.current;
      const el = box ? findPart(box, markdown, link) : null;
      if (box && el) {
        box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - GAP;
        return;
      }
      // The renderer may draw after this effect (lazy parts such as diagrams): look a few more times.
      if (++tries < 5) timer = setTimeout(attempt, 60);
    };
    attempt();
    return () => clearTimeout(timer);
  }, [popup, markdown, link]);
}

/** How many leading characters of a part's line find its paragraph in the drawn window. */
const PART_WORDS = 24;
const PART_TEXT = "p, li, h1, h2, h3, h4, h5, h6, td, blockquote";

function findPart(box: HTMLElement, markdown: string, link: HoverTarget["preview"]): Element | null {
  if (link.blockId) return box.querySelector(`[data-block-id="${CSS.escape(link.blockId)}"]`);
  if (link.heading) {
    const fragment = headingFragment(markdown, link.heading);
    const id = fragment?.split("#").pop();
    if (!id) return null;
    return box.querySelector(`[id="${CSS.escape(id)}"], [id="${CSS.escape(`user-content-${id}`)}"]`);
  }
  if (link.at !== undefined) {
    const lineStart = markdown.lastIndexOf("\n", link.at - 1) + 1;
    const end = markdown.indexOf("\n", link.at);
    const words = cutToGraphemes(stripLineMarker(markdown.slice(lineStart, end === -1 ? undefined : end)).trim(), PART_WORDS);
    if (!words) return null;
    return Array.from(box.querySelectorAll(PART_TEXT)).find((el) => el.textContent?.includes(words)) ?? null;
  }
  return null;
}
