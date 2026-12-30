import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { cutToGraphemes, headingFragment, stripFrontmatter, stripLineMarker } from "@onden/markdown";
import { readFootnotes } from "@onden/markdown/footnotes";
import { NotePreview } from "./markdownSurfaces";
import { Popover, usePopover } from "./ui";
import { embedSource } from "../lib/embedSources";
import { previewKey, type FootnotePreviewTarget, type NotePreviewTarget, type PreviewTarget } from "../lib/editorLinkFollow";
import type { HoverTarget, LinkHoverSink } from "../lib/editorLinkHover";
import { createHoverController, type HoverController } from "../lib/linkHoverPreview";
import { LINK_PREVIEW_SELECTOR, previewTargetOfElement, watchScrolls, type ReadNote } from "../lib/linkPreviewAttrs";
import { useT } from "../lib/i18n";
import { nodeIndexOf } from "../lib/nodeIndex";
import type { WikilinkNode } from "../lib/wikilinks";
import "./LinkHoverPreview.css";

// The hover preview of a [[link]] to another note, or of a footnote number: one read-only window, drawn by NotePreview.
// A note's text comes from the same notes an embed reads (lib/embedSources); a footnote's from the text the number is
// written in, with no request. A mouse, a pen or the keyboard's focus opens it; a finger only a footnote number (a tap). The rules of when it opens and closes are
// lib/linkHoverPreview; the editor reports its links through lib/editorLinkHover, the reading view's links are found
// by useDomLinkHover. A link inside the window previews once more (two windows at most); clicking one opens the note
// as a click anywhere does and closes the previews. The window hangs at a fixed point, so when what its link sits in
// scrolls (the page for the first window, the first window for the second) the link moves away and the window closes.

type OpenWikilink = (label: string, targetId: string | null, blockId?: string) => void;
/** What a reading view tells its preview, beyond what the editor does: a finger's tap and the keyboard's focus. */
type DomHoverSink = LinkHoverSink & {
  click(link: { key: string; target: HoverTarget }): boolean;
  keyPress(): void;
  focus(link: { key: string; target: HoverTarget }): void;
  blur(): void;
};
type Context = {
  nodes: readonly (WikilinkNode & { markdown?: string; body_len?: number })[];
  onOpenWikilink: OpenWikilink;
};

const GAP = 6;
const CARD_CLASS = "link-preview";

/** One preview level: the window to render (`surface`) and what feeds it (`sink`). `parent`: the window this one opens
 *  from, and `host` its element (where this level's links are drawn). */
type Nesting = { depth?: number; parent?: HoverController<HoverTarget>; host?: RefObject<HTMLElement | null> };
export function useLinkHover(ctx: Context & Nesting): { sink: DomHoverSink; surface: ReactNode } {
  const { depth = 1, parent, host } = ctx;
  const [shown, setShown] = useState<HoverTarget | null>(null);
  const [controller] = useState(() => createHoverController<HoverTarget>({ depth, show: (l) => setShown(l.target), hide: () => setShown(null) }));
  useEffect(() => () => controller.dispose(), [controller]);
  const latest = useRef(ctx);
  useEffect(() => { latest.current = ctx; });
  const sink = useMemo<DomHoverSink>(() => ({
    over: (e, link) => controller.overLink(e, link),
    leave: (e) => controller.leaveLink(e),
    press: (e) => controller.press(e),
    dismiss: () => controller.dismiss(),
    click: (link) => controller.clickLink(link),
    keyPress: () => controller.keyPress(),
    focus: (link) => controller.focusLink(link),
    blur: () => controller.blurLink(),
  }), [controller]);
  const open = useMemo<OpenWikilink>(() => (label, id, block) => { controller.dismiss(); latest.current.onOpenWikilink(label, id, block); }, [controller]);
  const surface = shown && (
    <LinkPreviewWindow key={`${previewKey(shown.preview)}`} target={shown} depth={depth} controller={controller} parent={parent} host={host}
      nodes={ctx.nodes} onOpenWikilink={open} />
  );
  return { sink, surface };
}

/** Feeds `sink` from the links MarkdownRenderer drew inside `ref` (they carry their target: lib/linkPreviewAttrs).
 *  `note`: the text drawn there. */
export function useDomLinkHover(ref: RefObject<HTMLElement | null>, sink: DomHoverSink, note: ReadNote, ready = true): void {
  const latest = useRef(note);
  useEffect(() => { latest.current = note; });
  useEffect(() => {
    const root = ref.current;
    if (!root || !ready) return;
    let current: Element | null = null;
    const linkOf = (e: Event) => {
      const el = e.target instanceof Element ? e.target.closest(LINK_PREVIEW_SELECTOR) : null;
      const preview = el ? previewTargetOfElement(el, latest.current) : null;
      if (!el || !preview) return null;
      const r = el.getClientRects()[0] ?? el.getBoundingClientRect();
      return { el, preview, link: { key: previewKey(preview), target: { preview, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } } } };
    };
    const leave = (e: PointerEvent) => { if (current) { current = null; sink.leave(e); } };
    const move = (e: PointerEvent) => {
      const found = linkOf(e);
      if (!found) { leave(e); return; }
      current = found.el;
      sink.over(e, found.link);
    };
    const down = (e: PointerEvent) => sink.press(e);
    // Whether a click on a footnote number opens its preview or jumps to the end is lib/linkHoverPreview's rule.
    const click = (e: Event) => {
      const found = linkOf(e);
      if (found && "footnote" in found.preview && sink.click(found.link)) e.preventDefault();
    };
    const key = () => sink.keyPress();
    // Only the keyboard's focus: a press focuses a link too, and has its own rules above.
    const focus = (e: Event) => {
      const found = linkOf(e);
      if (found && "footnote" in found.preview && found.el.matches(":focus-visible")) sink.focus(found.link);
    };
    const blur = () => sink.blur();
    root.addEventListener("pointermove", move);
    root.addEventListener("pointerleave", leave);
    root.addEventListener("pointerdown", down);
    root.addEventListener("click", click);
    root.addEventListener("keydown", key);
    root.addEventListener("focusin", focus);
    root.addEventListener("focusout", blur);
    return () => {
      root.removeEventListener("pointermove", move);
      root.removeEventListener("pointerleave", leave);
      root.removeEventListener("pointerdown", down);
      root.removeEventListener("click", click);
      root.removeEventListener("keydown", key);
      root.removeEventListener("focusin", focus);
      root.removeEventListener("focusout", blur);
    };
  }, [ref, sink, ready]);
}

/** The text a window draws from (a footnote's window draws one footnote of it) and the note it is read in: null while
 *  it is being fetched; a target that leads nowhere closes the window. */
function usePreviewText(preview: PreviewTarget, nodes: Context["nodes"], controller: HoverController<HoverTarget>) {
  const node = preview.noteId === null ? undefined : nodeIndexOf(nodes).get(preview.noteId);
  const footnote: FootnotePreviewTarget | null = "footnote" in preview ? preview : null;
  const [fetched, setFetched] = useState<string | null>(null);
  const own = useMemo(() => (footnote && readFootnotes(footnote.text).some((ref) => ref.key === footnote.footnote) ? footnote.text : null), [footnote]);
  useEffect(() => {
    if (footnote) { if (own === null) controller.dismiss(); return; }
    if (!node) { controller.dismiss(); return; }
    let live = true;
    void embedSource(node).then((source) => {
      if (!live) return;
      if (source.ok) setFetched(source.markdown); else controller.dismiss();
    });
    return () => { live = false; };
  }, [footnote, own, node, controller]);
  const text = useMemo(() => (footnote ? own : fetched === null ? null : stripFrontmatter(fetched)), [footnote, own, fetched]);
  return { node, text };
}

function LinkPreviewWindow({ target, depth, controller, parent, host, nodes, onOpenWikilink }: {
  target: HoverTarget; depth: number; controller: HoverController<HoverTarget>; parent?: HoverController<HoverTarget>;
  host?: RefObject<HTMLElement | null>; nodes: Context["nodes"]; onOpenWikilink: OpenWikilink;
}) {
  const t = useT();
  const { preview, rect } = target;
  const footnote = "footnote" in preview ? preview.footnote : undefined;
  const { node, text } = usePreviewText(preview, nodes, controller);

  const popover = usePopover<HTMLElement>({
    open: text !== null,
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
  }, [popover.popup, controller, parent, text]);

  // What the link sits in scrolled: the page outside every preview window, or the window this one opens from. Scrolling
  // inside this window (or one opened from it) keeps it.
  useEffect(() => watchScrolls((scrolled) => {
    const inPreview = scrolled instanceof Element && scrolled.closest(`.${CARD_CLASS}`) !== null;
    const inHost = scrolled instanceof Node && !!host?.current?.contains(scrolled);
    if (!inPreview || inHost) controller.dismiss();
  }), [controller, host]);

  useScrollToPart(popover.popup, text, "footnote" in preview ? null : preview);

  const body = useRef<HTMLDivElement>(null);
  const from = useMemo(() => (node ? { id: node.id, space_id: node.space_id } : null), [node]);
  const nested = useLinkHover({ nodes, onOpenWikilink, depth: depth + 1, parent: controller, host: popover.popup });
  useDomLinkHover(body, nested.sink, { id: preview.noteId ?? undefined, text: text ?? "" }, text !== null);

  if (text === null || (!node && footnote === undefined)) return null;
  return (
    <>
      <Popover popover={popover} label={footnote !== undefined ? t("Footnote preview") : t("Linked note preview")} role="group" className={CARD_CLASS}>
        <div ref={body} className={footnote !== undefined ? "link-preview-body link-preview-footnote" : "link-preview-body"}>
          <NotePreview nodes={nodes as WikilinkNode[]} from={from} onNavigate={onOpenWikilink} onlyFootnote={footnote}>{text}</NotePreview>
        </div>
        {/* Inside this window in React's tree, so a press in the next one is not "outside" this one. */}
        {nested.surface}
      </Popover>
    </>
  );
}

/** Scrolls the window to the heading, paragraph or part the link names; a part that is not found leaves the top. */
function useScrollToPart(popup: RefObject<HTMLDivElement | null>, markdown: string | null, link: NotePreviewTarget | null): void {
  useEffect(() => {
    if (markdown === null || !link) return;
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

function findPart(box: HTMLElement, markdown: string, link: NotePreviewTarget): Element | null {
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
