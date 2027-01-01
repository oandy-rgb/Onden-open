import { useCallback, useEffect, useRef, useState } from "react";
import type { NoteMemories, NoteMemory } from "@onden/contract";
import { addBlockTag, blockTagSlotsIn, cutToUnits, plainText } from "@onden/markdown";
import { withoutLineTrailers } from "@onden/markdown/block-id";
import { MEMORY_ITEM_CHARS } from "@onden/markdown/contract";
import { withoutBlockFunction } from "@onden/markdown/function-blocks";
import type { AiPageTabProps } from "../types";
import EmptyState from "../../components/EmptyState";
import { Button, Pressable } from "../../components/ui";
import { nodeNeedsBody } from "../../lib/api";
import { addToast, getNode } from "../../lib/appStore";
import { anchorSpansOf } from "../../lib/blockAnchorStore";
import { dataSync, drafts, reads } from "../../lib/data";
import { registerDictionary, useT, t as translate } from "../../lib/i18n";
import { useLiveRefetch } from "../../lib/liveInvalidation";
import { displayTitle } from "../../lib/noteLabel";
import { revealBlockInNote } from "../../lib/noteReveal";
import { spaceLabel, useSpaces } from "../../lib/spaces";
import { AI_PAGE_ZH_TW } from "./strings.zh-TW";
import "./AiPage.css";

registerDictionary("zh-TW", AI_PAGE_ZH_TW);

const keyOf = (item: NoteMemory) => `${item.note_id}\n${item.block_id ?? item.text}`;
/** Take the `{{memory}}` off one paragraph, as an edit of its note; true once accepted or durably queued. */
async function editNote(noteId: string, change: (markdown: string) => string): Promise<boolean> {
  try {
    if (nodeNeedsBody(getNode(noteId))) await dataSync.hydrateNode(noteId);
    const result = await drafts.editText(noteId, change);
    if (result === "missing") addToast(translate("Couldn't change this note. Open it and try again."), "error");
    return result === "applied";
  } catch { return false; /* The writer already reported it. */ }
}

/** Where `item`'s paragraph starts in `body`, for a change that wants it to carry the word (`marked`) or not to:
 *  "done" when it is already so, "unsure" when the text does not say which paragraph it is. Its anchor names it. Without
 *  one the words do: the whole paragraph, or its first MEMORY_ITEM_CHARS when the list cut it. */
function paragraphOf(body: string, item: NoteMemory, marked: boolean): number | "done" | "unsure" {
  const slots = blockTagSlotsIn(body, 0, body.length).map((s) => ({
    start: s.start, marked: s.functions.includes("memory"), text: withoutLineTrailers(body.slice(s.start, s.end)).trim(),
  }));
  const same = (text: string) => text === item.text || (text.length > MEMORY_ITEM_CHARS && cutToUnits(text, MEMORY_ITEM_CHARS) === item.text);
  const anchor = anchorSpansOf(item.note_id, body).find((a) => a.id === item.block_id);
  if (anchor) {
    // An anchor's offset may stand before the block's indent.
    const at = anchor.from + body.slice(anchor.from).search(/[^ \t]/);
    const named = slots.find((s) => s.start === at);
    if (named) return !same(named.text) ? "unsure" : named.marked === marked ? "done" : named.start;
  }
  const found = slots.filter((s) => s.marked !== marked && same(s.text));
  return found.length === 1 ? found[0]!.start : "unsure";
}

/** The AI page's 「記憶」 tab: the paragraphs marked `{{memory}}`, by space. */
export default function MemoryTab({ online, onOpenNode }: AiPageTabProps) {
  const t = useT();
  const { spaces } = useSpaces(online);
  const [read, setRead] = useState<NoteMemories | null>(null);
  const [failed, setFailed] = useState(false);
  const asked = useRef(0);
  const load = useCallback(() => {
    const mine = ++asked.current;
    return reads.agentMentions.memories().then(
      (next) => { if (mine === asked.current) { setRead(next); setFailed(false); } },
      () => { if (mine === asked.current) setFailed(true); });
  }, []);
  useEffect(() => { if (online) void load(); }, [online, load]);
  useLiveRefetch("changed", load, { onVisible: true, onOnline: true });

  if (!read) return <EmptyState size="inline" title={!online ? t("Connect to see what your AI remembers.") : failed ? t("Couldn't load this list. Try again later.") : t("Loading…")} />;
  if (read.memories.length === 0) return <p className="ai-page-quiet">{t("Write {example} after a paragraph and your AI remembers it.", { example: "{{memory}}" })}</p>;

  const open = (item: NoteMemory) => {
    if (item.block_id) revealBlockInNote(item.note_id, item.block_id);
    onOpenNode(item.note_id);
  };
  const leftToThePerson = (item: NoteMemory) => {
    addToast(t("Couldn't tell which paragraph this is. Change {example} in the note yourself.", { example: "{{memory}}" }), "error");
    open(item);
  };
  const forget = async (item: NoteMemory) => {
    let unsure = false, before = "", after = "";
    const accepted = await editNote(item.note_id, (body) => {
      const at = paragraphOf(body, item, false);
      unsure = at === "unsure";
      before = body;
      after = typeof at === "number" ? withoutBlockFunction(body, "memory", at) : body;
      return after;
    });
    if (!accepted) return;
    if (unsure) { leftToThePerson(item); return; }
    // Off the list at once: a queued edit reaches the server later.
    asked.current++;
    setRead((now) => now && { ...now, memories: now.memories.filter((m) => keyOf(m) !== keyOf(item)) });
    addToast(t("Forgotten. The words stay in your note."), "success", {
      label: t("Undo"),
      onClick: () => { void remember(item, before, after); },
    });
  };

  /** Undo of a forget that turned the body `before` into `after`. */
  const remember = async (item: NoteMemory, before: string, after: string) => {
    let unsure = false;
    await editNote(item.note_id, (body) => {
      if (body === after) return before;
      const at = paragraphOf(body, item, true);
      unsure = at === "unsure";
      return (typeof at === "number" && addBlockTag(body, at, "{{memory}}")) || body;
    });
    if (unsure) leftToThePerson(item);
    await load();
  };

  const inOrder = [...new Set(read.memories.map((m) => m.space_id))];
  return (
    <>
      {!online && <p className="ai-page-quiet" role="status">{t("Offline. This may be out of date.")}</p>}
      {inOrder.map((spaceId) => {
        const space = spaces.find((s) => s.id === spaceId);
        const name = space ? spaceLabel(space) : t("Another space");
        return (
          <section key={spaceId} aria-label={name}>
            <h3 className="ai-page-heading phone-section-heading">{name}</h3>
            <ul className="ai-work-list">
              {read.memories.filter((m) => m.space_id === spaceId).map((item) => (
                <li key={keyOf(item)} className="ai-work-row">
                  <Pressable className="ai-work-main" onClick={() => open(item)}>
                    <span className="ai-memory-text phone-list-text">{plainText(item.text) || item.text}</span>
                    <span className="ai-work-details phone-small-label">{[displayTitle(item.title), !item.carried && t("Your AI isn't given this one")].filter(Boolean).join(" · ")}</span>
                  </Pressable>
                  <Button size="sm" variant="ghost" className="ai-work-stop phone-control-text" onClick={() => { void forget(item); }}>{t("Forget")}</Button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}
