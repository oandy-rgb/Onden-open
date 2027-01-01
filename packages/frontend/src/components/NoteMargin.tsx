import { Fragment, Suspense, useDeferredValue, useMemo, useState, useSyncExternalStore } from "react";
import { AlignLeft, ArrowDownLeft, ArrowUpRight, Columns2, Hash, Waypoints } from "lucide-react";
import { parseBlocks } from "@onden/markdown";
import type { ContentNode } from "../lib/api";
import { useAllNodes, useEdges, useTagRows } from "../lib/appStore";
import { findBacklinkSnippet, findMentionSnippet, sentenceOf, type BacklinkSnippet } from "../lib/backlinks";
import { anchorsOf, anchorsVersion, blockAnchorsEnabled, watchAnchors } from "../lib/blockAnchorStore";
import { setPendingCursor } from "../lib/cursorHandoff";
import type { ReadStatus } from "../lib/data";
import { countsAsBacklink, useEdgeKinds } from "../lib/edgeKinds";
import { tn, useT } from "../lib/i18n";
import { lazyWithReload } from "../lib/lazyWithReload";
import { nodeIndexOf } from "../lib/nodeIndex";
import { displayTitle } from "../lib/noteLabel";
import { classNames } from "../lib/utils";
import { byUpdatedDesc } from "../lib/noteOrder";
import { noteLinks, noteNeighborhood } from "../lib/noteNeighborhood";
import type { NoteFunctionRow } from "../modules";
import { BacklinkSnippetView } from "./BacklinkSnippetView";
import InfoTagsTab, { infoCardTags } from "./InfoTagsTab";
import { hasShownAttributes } from "./NodeAttributesPanel";
import { NoteMarginRow } from "./NoteMarginRow";
import NoteLocations, { useHasShortcuts } from "./NoteLocations";
import NoteSwitches, { type useNoteSwitchList } from "./NoteSwitches";
import type { AttrWriteHandlers } from "./NoteTagCards";
import { Pressable } from "./ui";
import "./infoFunctions";
import "./NoteMargin.css";

// 「有關」: what the rest of the workspace says about this one note, like notes in a book's margin. The right panel
// draws it on a wide screen, a column from the right edge on a phone. From the top: the sentences that name this note,
// what the functions hold and the links as one name a row, the note's tags and fields, its paragraphs, and the way to
// the graph of all its relations. The words here are the person's own; what a row is, its icon says (owner,
// 2027-01-01: 「不要顯示太多系統文字」). This file knows no function by name.

// Loaded when a note has paragraphs to list, never at boot.
const InfoParagraphs = lazyWithReload(() => import("./InfoParagraphs"));

/** Sentences shown before 「再看 N 則」. */
const SENTENCES_SHOWN = 5;
/** Links shown before 「再看 N 則」. */
const LINKS_SHOWN = 5;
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

/** A sentence of another note that names this one; `linked`: with a link, not only the words. */
type Quote = { source: ContentNode; snippet: BacklinkSnippet; sentence: BacklinkSnippet; linked: boolean };

/** What is said when what the task count was built from is not yet what the server holds. */
function taskStatusLine(status: ReadStatus, t: ReturnType<typeof useT>): string | null {
  if (status === "pending") return t("Still saving…");
  if (status === "offline") return t("Offline: this note's tasks will update once you are back online.");
  if (status === "failed") return t("Some changes were not accepted. Your text is still on this device. The task list may be out of date.");
  return null;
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
  // Per-note: another note starts with five sentences, five links and its paragraphs closed.
  const closed = { id: node.id, sentences: false, links: false, paragraphs: false };
  const [openedFor, setOpenedFor] = useState(closed);
  const opened = openedFor.id === node.id ? openedFor : closed;

  const relations = useMemo(() => noteNeighborhood(node, nodes, edges, tags).relations, [node, nodes, edges, tags]);
  const { backlinks, outgoing } = useMemo(() => noteLinks(relations), [relations]);
  // The most recently edited first, so the order holds from one opening to the next.
  // A link with no words around it (drawn by hand, or its text is not on this device) has nothing to quote: it is a row.
  const { quoted, unquoted } = useMemo(() => {
    const quoted: Quote[] = [], unquoted: ContentNode[] = [];
    for (const source of [...backlinks].sort(byUpdatedDesc)) {
      const snippet = findBacklinkSnippet(source, node);
      if (snippet) quoted.push({ source, snippet, sentence: sentenceOf(snippet), linked: true });
      else unquoted.push(source);
    }
    return { quoted, unquoted };
  }, [backlinks, node]);

  // Notes that write this title as plain text without linking it. This reads every note's text, so it is keyed on a
  // deferred id: the note switch is drawn first.
  const deferredId = useDeferredValue(node.id);
  const mentions = useMemo(() => {
    const target = nodeIndexOf(nodes).get(deferredId);
    if (!target) return [];
    const linked = new Set(edges.filter((e) => e.target_node_id === target.id && countsAsBacklink(e)).map((e) => e.source_node_id));
    const found: Quote[] = [];
    for (const source of nodes) {
      if (source.id === target.id || linked.has(source.id)) continue;
      const snippet = findMentionSnippet(source, target.title);
      if (snippet && found.push({ source, snippet, sentence: sentenceOf(snippet), linked: false }) >= MENTIONS_MAX) break;
    }
    return found;
  }, [deferredId, nodes, edges]);

  // Until the deferred search is this note's, its answer is the note's before: two notes' sentences are never one list (a source
  // that names the one and links the other would be in it twice).
  const searched = deferredId === node.id;
  const sentences = searched ? [...quoted, ...mentions] : quoted;

  const link = (other: ContentNode, comesIn: boolean, kind?: string) => ({
    Icon: comesIn ? ArrowDownLeft : ArrowUpRight, name: comesIn ? t("Links to this note") : t("This note links to it"),
    text: displayTitle(other.title), aside: kind, onPress: () => onOpen(other.id),
  });
  const links = [
    ...unquoted.map((other) => link(other, true)),
    ...[...outgoing].sort(byUpdatedDesc).map((other) => link(other, false)),
    // Of another kind than a plain link (an arrow drawn and named by hand): its kind at the row's end.
    ...relations.filter((r) => (r.direction === "in" || r.direction === "out") && !r.plainLink)
      .map((r) => link(r.node, r.direction === "in", edgeKinds.label(r.edgeType ?? ""))),
  ];
  // A tag: its notes are listed in the page itself; here, how many.
  const members = relations.filter((r) => r.direction === "member").length;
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
  const listed = links.length > 0 || members > 0 || rows.some((row) => row.related);
  const canListParagraphs = anchorsOn && (hasParagraphs || lostParagraphs || opened.paragraphs);
  const between = hasShortcuts || hasCards || switches.length > 0 || !!statusLine;
  const nothing = searched && !sentences.length && !listed && !between && !canListParagraphs && !openRelations;

  const last = (canListParagraphs || openRelations) && (
    <>
      {canListParagraphs && <NoteMarginRow Icon={AlignLeft} name={t("Paragraphs")} text={t("Paragraphs")} expanded={opened.paragraphs} onPress={() => setOpenedFor({ ...opened, paragraphs: !opened.paragraphs })} />}
      {canListParagraphs && opened.paragraphs && <Suspense fallback={null}><InfoParagraphs key={node.id} node={node} canEdit={canEdit} onOpen={onOpen} /></Suspense>}
      {openRelations && <NoteMarginRow Icon={Waypoints} name={t("Full relations")} text={t("Full relations")} onPress={() => openRelations(node.id)} />}
    </>
  );

  return (
    <div className="note-margin">
      {sentences.length > 0 && (
        <section className="note-margin-sentences" aria-label={t("Sentences that name this note")}>
          {sentences.slice(0, opened.sentences ? undefined : SENTENCES_SHOWN).map(({ source, snippet, sentence, linked }) => (
            <div key={source.id} className={classNames("note-margin-quote", !linked && "is-unlinked")}>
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
          {sentences.length > SENTENCES_SHOWN && !opened.sentences && (
            <Pressable type="button" className="note-margin-more tap-target" onClick={() => setOpenedFor({ ...opened, sentences: true })}>
              {t("{n} more", { n: sentences.length - SENTENCES_SHOWN })}
            </Pressable>
          )}
        </section>
      )}

      <div className="note-margin-list">
        {rows.map(({ id, related, Entry }) => (
          <Fragment key={id}>
            {related?.entries.map((entry, i) => <NoteMarginRow key={i} Icon={related.Icon} name={related.name} text={entry.text} onPress={entry.run} />)}
            {Entry && <Suspense fallback={null}><Entry node={node} readOnly={false} /></Suspense>}
          </Fragment>
        ))}
        {links.slice(0, opened.links ? undefined : LINKS_SHOWN).map((row, i) => <NoteMarginRow key={i} {...row} />)}
        {links.length > LINKS_SHOWN && !opened.links && (
          <Pressable type="button" className="note-margin-more tap-target" onClick={() => setOpenedFor({ ...opened, links: true })}>{t("{n} more", { n: links.length - LINKS_SHOWN })}</Pressable>
        )}
        {members > 0 && <NoteMarginRow Icon={Hash} name={t("Notes with this tag")} text={tn("{n} note", "{n} notes", members)} />}
        {!between && last}
      </div>
      {statusLine && <p className="note-margin-status" role="status">{statusLine}</p>}
      {hasShortcuts && <div className="info-relations"><NoteLocations node={node} onOpen={onOpen} /></div>}

      <InfoTagsTab key={node.id} node={node} canEdit={canEdit} onOpen={onOpen} onAttrUpsert={onAttrUpsert} onAttrRemove={onAttrRemove} onTagsChanged={onTagsChanged} />
      <NoteSwitches node={node} switches={switches} />

      {between && last && <div className="note-margin-list">{last}</div>}
      {nothing && <p className="note-margin-none">{t("Nothing relates to this note yet.")}</p>}
    </div>
  );
}
