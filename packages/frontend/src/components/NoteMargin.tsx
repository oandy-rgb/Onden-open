import { Suspense, useDeferredValue, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Columns2 } from "lucide-react";
import { parseBlocks } from "@onden/markdown";
import type { ContentNode } from "../lib/api";
import { useAllNodes, useEdges, useTagRows } from "../lib/appStore";
import { findBacklinkSnippet, findMentionSnippet, sentenceOf, type BacklinkSnippet } from "../lib/backlinks";
import { anchorsOf, anchorsVersion, blockAnchorsEnabled, watchAnchors } from "../lib/blockAnchorStore";
import { setPendingCursor } from "../lib/cursorHandoff";
import type { ReadStatus } from "../lib/data";
import { countsAsBacklink, useEdgeKinds } from "../lib/edgeKinds";
import { useT } from "../lib/i18n";
import { lazyWithReload } from "../lib/lazyWithReload";
import { nodeIndexOf } from "../lib/nodeIndex";
import { displayTitle } from "../lib/noteLabel";
import { byUpdatedDesc } from "../lib/noteOrder";
import { fillLine, listLine, type NoteLine } from "../lib/noteLine";
import { noteLinks, noteNeighborhood } from "../lib/noteNeighborhood";
import type { NoteFunctionRow } from "../modules";
import { BacklinkSnippetView } from "./BacklinkSnippetView";
import InfoTagsTab, { infoCardTags } from "./InfoTagsTab";
import { hasShownAttributes } from "./NodeAttributesPanel";
import NoteLocations, { useHasShortcuts } from "./NoteLocations";
import NoteSwitches, { type useNoteSwitchList } from "./NoteSwitches";
import type { AttrWriteHandlers } from "./NoteTagCards";
import { Pressable } from "./ui";
import "./infoFunctions";
import "./NoteMargin.css";

// 「有關」: what the rest of the workspace says about this one note, like notes in a book's margin. The right panel
// draws it on a wide screen, and a phone draws the same in the bottom panel its header's 「資訊」 opens. From the top: the sentences that link
// here, a short paragraph (what each function says: hooks/useNoteFunctions; then mentions and links), the note's tags
// and fields, its paragraphs behind a button, and the way to the graph of all its relations. This file knows no function by name.

// Loaded when a note has paragraphs to list, never at boot.
const InfoParagraphs = lazyWithReload(() => import("./InfoParagraphs"));

/** Sentences shown before 「再看 N 則」. */
const SENTENCES_SHOWN = 5;
/** Unlinked mentions are scanned up to this many. */
const MENTIONS_MAX = 20;

type NoteMarginProps = AttrWriteHandlers & {
  node: ContentNode;
  canEdit: boolean;
  rows: readonly NoteFunctionRow[];
  tasksStatus: ReadStatus;
  switches: ReturnType<typeof useNoteSwitchList>;
  onOpen: (id: string) => void;
  /** Open a note on the other side, keeping this one. Absent where there is no side by side (a phone). */
  onOpenBeside?: (id: string) => void;
  /** The graph page centred on this note. */
  onOpenFullRelations?: (id: string) => void;
  onTagsChanged?: () => void | Promise<void>;
};

const NO_TAGS: never[] = [];

/** What is said when what the task sentence was built from is not yet what the server holds. */
function taskStatusLine(status: ReadStatus, t: ReturnType<typeof useT>): string | null {
  if (status === "pending") return t("Still saving…");
  if (status === "offline") return t("Offline: this note's tasks will update once you are back online.");
  if (status === "failed") return t("Some changes were not accepted. Your text is still on this device. The task list may be out of date.");
  return null;
}

/** Punctuation that may not start a line. It is drawn inside the name's button, so it follows the name's last line
 *  while a long name still wraps; only the name is underlined, and the button's accessible name leaves the mark out. */
const CLOSING = /^[、。，,.;；：:！？!?）)」』]+/;

function Line({ line }: { line: NoteLine }): ReactNode {
  const out: ReactNode[] = [];
  for (let i = 0; i < line.length; i++) {
    const part = line[i]!;
    if (typeof part === "string") { out.push(part); continue; }
    const next = line[i + 1];
    const closing = typeof next === "string" ? CLOSING.exec(next)?.[0] : undefined;
    out.push(
      <Pressable key={i} type="button" className="note-margin-name" onClick={part.run}>
        <span className="note-margin-name-text">{part.text}</span>
        {closing && <span className="note-margin-name-mark" aria-hidden="true">{closing}</span>}
      </Pressable>,
    );
    if (typeof next === "string" && closing) {
      if (next.length > closing.length) out.push(next.slice(closing.length));
      i++;
    }
  }
  return <span>{out}</span>;
}

/** Land on the link (or the mention), selected, then open that note with `open`. */
function openAt(source: ContentNode, snippet: BacklinkSnippet, open: (id: string) => void): void {
  setPendingCursor(source.id, snippet.linkAbsStart, snippet.linkAbsStart + (snippet.linkEnd - snippet.linkStart));
  open(source.id);
}

export default function NoteMargin({ node, canEdit, rows, tasksStatus, switches, onOpen, onOpenBeside, onOpenFullRelations, onAttrUpsert, onAttrRemove, onTagsChanged }: NoteMarginProps) {
  const t = useT();
  const nodes = useAllNodes();
  const edges = useEdges();
  const tags = useTagRows() ?? NO_TAGS;
  const edgeKinds = useEdgeKinds();
  const hasShortcuts = useHasShortcuts(node.id);
  // Per-note: another note starts with five sentences and its paragraphs closed.
  const [openedFor, setOpenedFor] = useState({ id: node.id, all: false, paragraphs: false });
  const opened = openedFor.id === node.id ? openedFor : { id: node.id, all: false, paragraphs: false };

  const relations = useMemo(() => noteNeighborhood(node, nodes, edges, tags).relations, [node, nodes, edges, tags]);
  const { backlinks, outgoing } = useMemo(() => noteLinks(relations), [relations]);
  // The most recently edited first, so the order holds from one opening to the next.
  // A link with no words around it (drawn by hand, or its text is not on this device) has nothing to quote: it is named in the paragraph.
  const { sentences, unquoted } = useMemo(() => {
    const sentences: { source: ContentNode; snippet: BacklinkSnippet; sentence: BacklinkSnippet }[] = [], unquoted: ContentNode[] = [];
    for (const source of [...backlinks].sort(byUpdatedDesc)) {
      const snippet = findBacklinkSnippet(source, node);
      if (snippet) sentences.push({ source, snippet, sentence: sentenceOf(snippet) });
      else unquoted.push(source);
    }
    return { sentences, unquoted };
  }, [backlinks, node]);

  // Notes that write this title as plain text without linking it. This reads every note's text, so it is keyed on a
  // deferred id: the note switch is drawn first.
  const deferredId = useDeferredValue(node.id);
  const mentions = useMemo(() => {
    const target = nodeIndexOf(nodes).get(deferredId);
    if (!target) return [];
    const linked = new Set(edges.filter((e) => e.target_node_id === target.id && countsAsBacklink(e)).map((e) => e.source_node_id));
    const found: { source: ContentNode; snippet: BacklinkSnippet }[] = [];
    for (const source of nodes) {
      if (source.id === target.id || linked.has(source.id)) continue;
      const snippet = findMentionSnippet(source, target.title);
      if (snippet && found.push({ source, snippet }) >= MENTIONS_MAX) break;
    }
    return found;
  }, [deferredId, nodes, edges]);

  const named = (other: ContentNode, run: () => void = () => onOpen(other.id)) => ({ text: displayTitle(other.title), run });
  const parent = hasShortcuts ? undefined : relations.find((r) => r.direction === "parent");
  // Relations of another kind than a plain link (an arrow drawn and named by hand): which way it points, and its kind.
  const members = relations.filter((r) => r.direction === "member").length;
  const typed = relations.filter((r) => (r.direction === "in" || r.direction === "out") && !r.plainLink);
  const lines: NoteLine[] = [
    ...(parent ? [fillLine("Under {name}.", [named(parent.node)])] : []),
    ...rows.flatMap((row) => (row.related && row.line ? [row.line] : [])),
    ...(mentions.length ? [fillLine("Mentioned without a link by {names}.", listLine(mentions.map(({ source, snippet }) => named(source, () => openAt(source, snippet, onOpen)))))] : []),
    ...(unquoted.length ? [fillLine("{names} links to this note.", listLine(unquoted.map((other) => named(other))))] : []),
    ...(outgoing.length ? [fillLine("This note links to {names}.", listLine([...outgoing].sort(byUpdatedDesc).map((other) => named(other))))] : []),
    ...(["out", "in"] as const).flatMap((direction) => {
      const names = typed.filter((r) => r.direction === direction).map((r) => ({ ...named(r.node), text: `${displayTitle(r.node.title)} (${edgeKinds.label(r.edgeType ?? "")})` }));
      return names.length ? [fillLine(direction === "out" ? "This note also relates to {names}." : "{names} also relates to this note.", listLine(names))] : [];
    }),
    // A tag: its notes are listed in the page itself; here, how many.
    ...(members ? [[t("{n} notes have this tag.", { n: members })]] : []),
  ];
  const statusLine = taskStatusLine(tasksStatus, t);

  const hasCards = infoCardTags(node, tags).length > 0 || hasShownAttributes(node.attrs);
  // Paragraphs carry their topics in `{…}`; the list itself reads what the server anchored.
  const anchorsOn = useSyncExternalStore(watchAnchors, blockAnchorsEnabled, () => false);
  const body = node.markdown ?? "";
  const hasParagraphs = useMemo(() => anchorsOn && body.includes("{") && parseBlocks(body).some((b) => b.tags.length > 0), [anchorsOn, body]);
  // A paragraph whose place was lost is listed there too, though the text may no longer carry any `{…}`.
  useSyncExternalStore(watchAnchors, anchorsVersion, () => 0);
  const lostParagraphs = anchorsOf(node.id).some((anchor) => anchor.status === "lost");
  const openRelations = relations.length > 0 ? onOpenFullRelations : undefined;
  const nothing = !openRelations && !sentences.length && !lines.length && !statusLine && !hasShortcuts && !hasCards && !hasParagraphs && !lostParagraphs && !switches.length;

  return (
    <div className="note-margin">
      {sentences.length > 0 && (
        <section className="note-margin-sentences" aria-label={t("Sentences that link here")}>
          {sentences.filter((_, i) => opened.all || i < SENTENCES_SHOWN).map(({ source, snippet, sentence }) => (
            <div key={source.id} className="note-margin-quote">
              <Pressable type="button" className="note-margin-sentence" title={t("Open {title}", { title: displayTitle(source.title) })} onClick={() => openAt(source, snippet, onOpen)}>
                <BacklinkSnippetView snippet={sentence} />
              </Pressable>
              <div className="note-margin-source">
                <span className="note-margin-source-title">{displayTitle(source.title)}</span>
                {onOpenBeside && (
                  <Pressable type="button" className="note-margin-beside tap-target" aria-label={t("Open beside")} title={t("Open beside")} onClick={() => openAt(source, snippet, onOpenBeside)}>
                    <Columns2 size={16} aria-hidden="true" />
                  </Pressable>
                )}
              </div>
            </div>
          ))}
          {sentences.length > SENTENCES_SHOWN && !opened.all && (
            <Pressable type="button" className="note-margin-more tap-target" onClick={() => setOpenedFor({ ...opened, all: true })}>
              {t("{n} more", { n: sentences.length - SENTENCES_SHOWN })}
            </Pressable>
          )}
        </section>
      )}

      <p className="note-margin-prose">
        {lines.map((line, i) => <Line key={i} line={line} />)}
        {rows.map((row) => row.related && row.Line ? <Suspense key={row.id} fallback={null}><row.Line node={node} readOnly={false} /></Suspense> : null)}
      </p>
      {statusLine && <p className="note-margin-status" role="status">{statusLine}</p>}
      {hasShortcuts && <div className="info-relations"><NoteLocations node={node} onOpen={onOpen} /></div>}

      <InfoTagsTab key={node.id} node={node} canEdit={canEdit} onOpen={onOpen} onAttrUpsert={onAttrUpsert} onAttrRemove={onAttrRemove} onTagsChanged={onTagsChanged} />
      <NoteSwitches node={node} switches={switches} />

      {anchorsOn && (hasParagraphs || lostParagraphs || opened.paragraphs) && (
        <section className="note-margin-paragraphs">
          <Pressable type="button" className="note-margin-fold tap-target" aria-expanded={opened.paragraphs} onClick={() => setOpenedFor({ ...opened, paragraphs: !opened.paragraphs })}>
            {opened.paragraphs ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
            <span>{t("Paragraphs in this note")}</span>
          </Pressable>
          {opened.paragraphs && <Suspense fallback={null}><InfoParagraphs key={node.id} node={node} canEdit={canEdit} onOpen={onOpen} /></Suspense>}
        </section>
      )}
      {openRelations && (
        <Pressable type="button" className="note-margin-more tap-target" onClick={() => openRelations(node.id)}>{t("Full relations")}</Pressable>
      )}
      {nothing && <p className="note-margin-none">{t("Nothing relates to this note yet.")}</p>}
    </div>
  );
}
