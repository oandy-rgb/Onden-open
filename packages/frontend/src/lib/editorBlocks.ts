import { syntaxTree } from "@codemirror/language";
import { blocksParsable, blockTagSlot, lineMarkerLength, mayHaveBlocks, parseBlocks, taskBoxEdit, type ParsedBlock, type Span } from "@onden/markdown";
import { functionOfWord, functionWord, type BlockFunction } from "@onden/markdown/block-functions";
import { trailingGroups } from "@onden/markdown/block-id";
import { appendAll } from "@onden/markdown/contract";
import { EditorState, Facet, StateEffect, StateField, Transaction, type Extension, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, showPanel, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { t } from "./i18n";
import { NO_WORDS, isLineWord } from "./lineWords";
import { composingField, trackComposing } from "./editorComposing";
import { untickedBoxEnd } from "./editorCheckboxes";

// Block nodes in the editor (docs/architecture/block-nodes.md, B2).
//
// A block's trailing `{…}` shows as tag chips; it stays in the text (and in exports). The rules come from the same
// parser the server uses on save (@onden/markdown parseBlocks), so the editor and the server agree on which blocks
// are block nodes. A paragraph's identity is not in the text at all (it is a row in block_anchors, lib/editorAnchors),
// so there is nothing here to hide or protect: what the person types is what is saved.
//
//   - chips: the `{…}` is replaced by chips and each `{{function}}` by its icon, except while the cursor is on
//     that line, where the text shows (styled) so it can be edited as text;
//   - a task mark (`{{task}}`, or the older `{task}`, on a checkbox line) is not a text chip:
//     the checkbox already says it is a task, so it shows as a faint icon at
//     the line end. Its text shows only while the selection touches the `{…}`
//     (not the whole line), and a Backspace/Delete that would take just one
//     brace first selects the whole `{…}`, because removing the tag trashes
//     the task (backend modules/tasks/blockTasks.ts). Words typed after it, or
//     on the line under it, would leave it mid-text with the same result, so
//     the editor keeps it at the end of its item (keepTaskTag), and does not
//     join a line onto it (keepTaskLineBreak);
//   - range: while the cursor is inside a block node, a line marks how far
//     the block reaches;
//   - a note too long to read (BLOCK_PARSE_MAX) gets a notice when it uses
//     block tags, so a tag that won't take effect doesn't look like it did.
//
// Parsing waits for a pause in typing; until then, positions map through the
// edits.

export type BlockScan = {
  blocks: ParsedBlock[];
  /** Over BLOCK_PARSE_MAX and written with block tags. */
  tooLong: boolean;
};

const PARSE_DELAY_MS = 250;

export function scanBlocks(text: string): BlockScan {
  if (!blocksParsable(text)) return { blocks: [], tooLong: mayHaveBlocks(text) };
  return { blocks: parseBlocks(text), tooLong: false };
}

const rescan = StateEffect.define<BlockScan>();

const mapSpan = (span: Span | null, tr: Transaction): Span | null =>
  span && { from: tr.changes.mapPos(span.from, 1), to: tr.changes.mapPos(span.to, -1) };

export const blockScanField = StateField.define<BlockScan>({
  create: (state) => scanBlocks(state.doc.toString()),
  update(scan, tr) {
    for (const e of tr.effects) if (e.is(rescan)) return e.value;
    if (!tr.docChanged) return scan;
    // Until the next parse: keep the blocks, moved with the text.
    return {
      tooLong: scan.tooLong,
      blocks: scan.blocks.map((b) => ({
        ...b,
        start: tr.changes.mapPos(b.start, 1),
        end: tr.changes.mapPos(b.end, -1),
        marks: { run: mapSpan(b.marks.run, tr), tagSlot: mapSpan(b.marks.tagSlot, tr), ref: null },
      })),
    };
  },
});

const reparseAfterPause = ViewPlugin.fromClass(class {
  timer: ReturnType<typeof setTimeout> | null = null;
  constructor(readonly view: EditorView) {}
  update(update: ViewUpdate) {
    if (!update.docChanged) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.view.dispatch({ effects: rescan.of(scanBlocks(this.view.state.doc.toString())) });
    }, PARSE_DELAY_MS);
  }
  destroy() { if (this.timer) clearTimeout(this.timer); }
});

/** The words that make a checkbox line a task in this workspace (the server's, lib/lineWords); empty while the
 *  tasks module is off. The first is the one the editor writes. */
export const blockTaskWords = Facet.define<readonly string[], readonly string[]>({
  combine: (values) => values.find((v) => v.length > 0) ?? NO_WORDS,
});

/** True while the review module is off: `{{review}}` makes no card, so it reads as written (a `{{task}}` does the same
 *  with no task words). */
export const blockCardsOff = Facet.define<boolean, boolean>({ combine: (values) => values.includes(true) });

const isTaskWord = (tag: string, words: readonly string[]) => isLineWord(tag, words);

/** Whether a block's marks make a line a task: `{{task}}`, or one of the workspace's `{…}` words. Never while the
 *  tasks module is off (no words). */
const marksTask = (marks: { tags: readonly string[]; functions: readonly BlockFunction[] }, words: readonly string[]) =>
  words.length > 0 && (marks.functions.includes("task") || marks.tags.some((tag) => isTaskWord(tag, words)));

/** `name` is the task mark, written either way (a function's braces full-width too: halfWidthFunctions writes them half). */
const namesTask = (name: string, words: readonly string[]) =>
  words.length > 0 && (functionOfWord(name.trim().replace(/｛/g, "{").replace(/｝/g, "}")) === "task" || isTaskWord(name.replace(/[\s{},]/g, ""), words));

/** What the task tag did that the person should be told: `created` lines became tasks by one edit (reported from
 *  two up: one task is plain to see), or the tag was refused because the block is a heading or a quote. */
type TaskNotice = { created: number } | { refused: "heading" | "quote" };

/** Who tells the person (MarkdownEditor: a toast). Without one the edit still happens, silently. */
export const taskNotice = Facet.define<(notice: TaskNotice) => void, ((notice: TaskNotice) => void) | null>({
  combine: (values) => values[0] ?? null,
});

/** Why the block at `pos` cannot take the tag `name`: it is the task tag and the block is a heading or a quote. Then
 *  nothing may be written for it — a lone `{task}` there is a task that never counts — and the person is told
 *  (`tellTask`). Null when the tag can go on. */
export function taskTagRefusal(state: EditorState, doc: string, pos: number, name: string): "heading" | "quote" | null {
  if (!namesTask(name, state.facet(blockTaskWords))) return null;
  const edit = taskBoxEdit(doc, pos);
  return edit && "refused" in edit ? edit.refused : null;
}

/** Whether a line of text ends with marks that make it a task. Its checkbox came from the tag, so Enter must not
 *  hand the next line a box of its own (components/MarkdownEditor handleBlockEnter). */
export function endsWithTaskTag(state: EditorState, lineText: string): boolean {
  const taskWords = state.facet(blockTaskWords);
  return taskWords.length > 0 && trailingGroups(lineText, 0, lineText.trimEnd().length)
    .some((g) => (g.fn ? g.fn === "task" : lineText.slice(g.from + 1, g.to - 1).split(/[\s,]+/).some((tag) => tag !== "" && isTaskWord(tag, taskWords))));
}

/** Where the checkbox line holding `pos` takes a task tag: just after its unticked box, which is inside that item
 *  wherever on the line the caret is. Null when the line has no unticked box. */
export function taskSlotPos(state: EditorState, pos: number): number | null {
  const line = state.doc.lineAt(pos);
  return untickedBoxEnd(state, line.from, line.to);
}

/** Whether the line at `pos` can be made into a task: it holds an unticked box and its item is not one already
 *  (making it one again would change nothing). What the paragraph tools and the shortcut offer. Only the item's own
 *  lines are parsed (its first paragraph, where its `{…}` is), not the note. */
export function canBecomeTask(state: EditorState, pos: number): boolean {
  const box = taskSlotPos(state, pos);
  if (box === null) return false;
  let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(box, -1);
  while (node && node.name !== "ListItem") node = node.parent;
  const words = node?.getChild("Task");
  if (!node || !words) return true;
  // Quote marks and indentation are the containers', not the item's.
  const bare = (text: string) => text.replace(/\n[ \t>]*/g, "\n");
  const item = bare(state.doc.sliceString(node.from, words.to));
  const taskWords = state.facet(blockTaskWords);
  const slot = blockTagSlot(item, bare(state.doc.sliceString(node.from, box)).length);
  return !slot || !marksTask(slot, taskWords);
}

export function tellTask(state: EditorState, notice: TaskNotice): void {
  state.facet(taskNotice)?.(notice);
}

const SVG_NS = "http://www.w3.org/2000/svg";

class TagChips extends WidgetType {
  constructor(readonly tags: string[], readonly functions: readonly BlockFunction[], readonly taskWords: readonly string[],
    readonly off: Partial<Record<BlockFunction, boolean>>) { super(); }
  eq(other: TagChips) {
    const same = (a: readonly string[], b: readonly string[]) => a.join("\u0000") === b.join("\u0000");
    return same(other.tags, this.tags) && same(other.functions, this.functions) && same(other.taskWords, this.taskWords) && this.functions.every((fn) => other.off[fn] === this.off[fn]);
  }
  toDOM() {
    const wrap = document.createElement("span");
    wrap.className = "cm-block-tags";
    for (const fn of this.functions) {
      // with its module off a `{{task}}` or `{{review}}` does nothing: it reads as written
      wrap.append(this.off[fn] ? document.createTextNode(functionWord(fn)) : functionIcon(wrap, fn));
    }
    for (const tag of this.tags) {
      // `{task}` beside `{{task}}` is one mark
      if (isTaskWord(tag, this.taskWords)) { if (!this.functions.includes("task")) wrap.append(functionIcon(wrap, "task")); continue; }
      const chip = document.createElement("span");
      chip.className = "cm-block-tag";
      chip.textContent = tag;
      wrap.append(chip);
    }
    return wrap;
  }
  ignoreEvent() { return false; }
}

/** Each function's icon (lucide CircleCheck, GraduationCap: a CodeMirror widget is plain DOM, not React). */
const FUNCTION_ICONS: Record<BlockFunction, { label: () => string; shapes: readonly (readonly [string, Record<string, string>])[] }> = {
  task: { label: () => t("Task"), shapes: [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "m9 12 2 2 4-4" }]] },
  review: { label: () => t("Review"), shapes: [
    ["path", { d: "M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z" }],
    ["path", { d: "M22 10v6" }], ["path", { d: "M6 12.5V16a6 3 0 0 0 12 0v-3.5" }],
  ] },
  // lucide Sparkles, Bookmark
  skill: { label: () => t("Skill"), shapes: [["path", { d: "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z" }]] },
  memory: { label: () => t("Memory"), shapes: [["path", { d: "m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" }]] },
};

function functionIcon(parent: HTMLElement, fn: BlockFunction): HTMLElement {
  const label = FUNCTION_ICONS[fn].label();
  const holder = parent.ownerDocument.createElement("span");
  holder.className = "cm-block-task-icon";
  holder.setAttribute("role", "img");
  holder.setAttribute("aria-label", label);
  holder.title = label;
  const svg = parent.ownerDocument.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ width: "14", height: "14", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  for (const [name, attrs] of FUNCTION_ICONS[fn].shapes) {
    const shape = parent.ownerDocument.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    svg.append(shape);
  }
  holder.append(svg);
  return holder;
}

/** The innermost block node whose scope holds `pos`. */
export function blockAt(blocks: ParsedBlock[], pos: number): ParsedBlock | null {
  let best: ParsedBlock | null = null;
  for (const b of blocks) {
    if (b.start <= pos && pos <= b.end && (!best || b.end - b.start < best.end - best.start)) best = b;
  }
  return best;
}

function buildDecorations(state: EditorState): DecorationSet {
  const { blocks } = state.field(blockScanField);
  const doc = state.doc;
  const sel = state.selection.main;
  const head = sel.head;
  const cursorLine = doc.lineAt(head).number;
  const taskWords = state.facet(blockTaskWords);
  const off = { task: taskWords.length === 0, review: state.facet(blockCardsOff) };
  const ranges: Range<Decoration>[] = [];
  for (const b of blocks) {
    const tags = b.marks.run;
    if (tags && tags.from < tags.to && tags.to <= doc.length) {
      // A task mark or a function shows its text only while the selection touches the marks;
      // tags alone show it on the whole cursor line.
      const isMark = b.functions.length > 0 || b.tags.some((tag) => isTaskWord(tag, taskWords));
      const showRaw = isMark ? sel.from <= tags.to && sel.to >= tags.from : doc.lineAt(tags.from).number === cursorLine;
      if (showRaw) ranges.push(Decoration.mark({ class: "cm-block-tags-raw" }).range(tags.from, tags.to));
      else ranges.push(Decoration.replace({ widget: new TagChips(b.tags, b.functions, taskWords, off) }).range(tags.from, tags.to));
    }
  }
  const current = blockAt(blocks, head);
  if (current && current.end <= doc.length) {
    const first = doc.lineAt(current.start).number;
    // A scope ending at a line start (a heading's section) stops before it.
    const endPos = current.end > current.start && doc.lineAt(current.end).from === current.end ? current.end - 1 : current.end;
    const last = doc.lineAt(endPos).number;
    for (let n = first; n <= last; n++) {
      const line = doc.line(n);
      ranges.push(Decoration.line({ class: n === first ? "cm-block-range cm-block-range-first" : n === last ? "cm-block-range cm-block-range-last" : "cm-block-range" }).range(line.from));
    }
  }
  return Decoration.set(ranges, true);
}

const blockDecorations = StateField.define<DecorationSet>({
  create: buildDecorations,
  update(deco, tr) {
    const switched = tr.startState.facet(blockTaskWords) !== tr.state.facet(blockTaskWords) || tr.startState.facet(blockCardsOff) !== tr.state.facet(blockCardsOff);
    if (switched || tr.docChanged || tr.selection || tr.effects.some((e) => e.is(rescan))) return buildDecorations(tr.state);
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Backspace right after a task tag's `}` (or Delete right before its `{`)
 *  selects the whole `{…}` instead; the next press deletes it. */
const protectTaskTag = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent("delete.backward") || tr.isUserEvent("delete.forward"))) return tr;
  const taskWords = tr.startState.facet(blockTaskWords);
  if (taskWords.length === 0) return tr;
  const forward = tr.isUserEvent("delete.forward");
  let single: { from: number; to: number } | null = null;
  let count = 0;
  tr.changes.iterChangedRanges((from, to) => { single = { from, to }; count++; });
  const hit = single as { from: number; to: number } | null;
  if (count !== 1 || !hit || hit.to - hit.from !== 1) return tr;
  const tags = tr.startState.field(blockScanField).blocks
    .map((b) => (marksTask(b, taskWords) ? b.marks.run : null))
    .find((m) => m && (forward ? m.from === hit.from : m.to === hit.to));
  if (!tags) return tr;
  return { selection: { anchor: tags.to, head: tags.from }, scrollIntoView: true };
});

/** The task tag gives its line a box (@onden/markdown taskBoxEdit), in the same transaction as the tag, so one undo
 *  takes both back. Every way the tag arrives is one edit that writes the tag's name into a `{…}`: the `{` picker,
 *  the paragraph menu, the phone bar's 「加標籤」, a typed closing `}`. Large edits (paste, drop, a note loaded from
 *  elsewhere) are not "applying the tag". While an IME composes nothing changes; when the composition ends, a tag
 *  closed by it is looked at then. Removing the tag leaves the box (a plain checkbox). */
const boxWithTaskTag = EditorState.transactionFilter.of((tr) => {
  const taskWords = tr.startState.facet(blockTaskWords);
  if (taskWords.length === 0 || tr.annotation(Transaction.remote)) return tr;
  if (["undo", "redo", "input.paste", "input.drop", "move", "delete"].some((e) => tr.isUserEvent(e))) return tr;
  const wasComposing = tr.startState.field(composingField, false) === true;
  const composing = tr.state.field(composingField, false) === true;
  if (composing) return tr;
  const spots: number[] = [];
  if (tr.docChanged && !wasComposing) {
    tr.changes.iterChanges((_fa, _ta, _fb, toB, inserted) => {
      const text = inserted.toString();
      // a full-width `｝` closes a `｛｛task｝｝` as `}` does: the filter that writes it half-width runs after this one
      if (toB > 0 && (text === "}" || text === "｝" || (text.length <= Math.max(functionWord("task").length, ...taskWords.map((word) => word.length)) + 4 && namesTask(text, taskWords)))) spots.push(toB - 1);
    });
  } else if (wasComposing) {
    const head = tr.newSelection.main.head;
    if (head > 0) spots.push(head - 1);
  }
  if (spots.length === 0) return tr;
  const doc = tr.newDoc.toString();
  const seen = new Set<number>();
  const changes: { from: number; to: number; insert: string }[] = [];
  let created = 0;
  let refused: "heading" | "quote" | null = null;
  for (const pos of spots) {
    const slot = blockTagSlot(doc, pos);
    if (!slot?.run || pos < slot.run.from || pos >= slot.run.to || seen.has(slot.start)) continue;
    seen.add(slot.start);
    if (!marksTask(slot, taskWords)) continue;
    const edit = taskBoxEdit(doc, slot.start);
    if (edit && "refused" in edit) refused = edit.refused;
    else if (edit) { appendAll(changes, edit.changes); created += edit.tasks; }
  }
  if (refused) {
    tellTask(tr.startState, { refused });
    // A typed `}` stays what it was typed as; a tag written by a menu or the picker is not left behind half done.
    if (changes.length === 0 && !tr.isUserEvent("input.type")) return {};
  }
  if (created >= 2) tellTask(tr.startState, { created });
  return changes.length === 0 ? tr : [tr, { changes, sequential: true }];
});

/** The `{…}` with a task tag ending where the text before `pos` (blank space aside) ends, while it tags a list item. */
function taskTagBefore(state: EditorState, pos: number): Span | null {
  let to = pos;
  while (to > 0 && /\s/.test(state.sliceDoc(to - 1, to))) to--;
  if (state.sliceDoc(to - 1, to) !== "}") return null;
  const line = state.doc.lineAt(to - 1);
  const upTo = line.text.slice(0, to - line.from);
  if (!endsWithTaskTag(state, upTo)) return null; // almost every edit ends here, before any parse
  const from = line.from + trailingGroups(upTo, 0, upTo.length)[0]!.from;
  const slot = blockTagSlot(state.doc.toString(), from);
  return slot?.kind === "listItem" && slot.run?.from === from && slot.run.to === to ? { from, to } : null;
}

type MarkdownChange = { from: number; to: number; insert: string };
/** A task tag held while an IME composes; `broke`: the composition took the line break after it (keepTaskLineBreak). */
type HeldTag = Span & { broke?: boolean };

/** What makes the task tag at `tag`, which tagged its list item before this edit, tag it again; null when it still
 *  does, or nothing safe would. The tag stays on its line: words typed after it go before it, and a line under it that
 *  has become part of the item's text is set apart by a blank line. */
function keepTagged(markdown: string, tag: HeldTag): MarkdownChange[] | null {
  const tagged = (text: string, at: number) => {
    const slot = blockTagSlot(text, at);
    return slot?.kind === "listItem" && slot.run?.from === at;
  };
  if (tagged(markdown, tag.from)) return null;
  const endOfLine = (from: number) => { const nl = markdown.indexOf("\n", from); return nl === -1 ? markdown.length : nl; };
  const eol = endOfLine(tag.to);
  const below = eol < markdown.length ? markdown.slice(eol + 1, endOfLine(eol + 1)) : "";
  const trailing = markdown.slice(tag.to, eol).trim() !== "";
  const keeps = (changes: MarkdownChange[], at: number) => {
    let after = markdown;
    for (let i = changes.length - 1; i >= 0; i--) after = after.slice(0, changes[i]!.from) + changes[i]!.insert + after.slice(changes[i]!.to);
    return tagged(after, at) ? changes : null;
  };
  const apart = { from: eol, to: eol, insert: "\n" };
  if (!trailing) return below.trim() === "" ? null : keeps([apart], tag.from);
  // What keepTaskLineBreak would have done had it not waited for the IME: the line break back after the tag.
  if (tag.broke) return keeps([{ from: tag.to, to: tag.to, insert: "\n" }], tag.from) ?? keeps([{ from: tag.to, to: tag.to, insert: "\n\n" }], tag.from);
  const lineStart = markdown.lastIndexOf("\n", tag.from - 1) + 1;
  const blank = (at: number) => markdown[at] === " " || markdown[at] === "\t";
  // The blank after the line's marks (`- [ ] `) is theirs: without it the line is no list item or has no box. An item
  // with no words yet has only that blank before the tag, so it stays and the ones typed after the tag go instead.
  const marks = lineStart + lineMarkerLength(markdown.slice(lineStart, tag.from));
  let from = tag.from;
  while (from > marks && blank(from - 1)) from--;
  let to = tag.to;
  if (from === marks) while (blank(to)) to++;
  const end = markdown.slice(0, eol).trimEnd().length;
  const move = [{ from, to, insert: "" }, { from: end, to: end, insert: ` ${markdown.slice(tag.from, tag.to)}` }];
  const at = end - (to - from) + 1;
  // Words after the tag AND a line under it (one paste): move the one, set the other apart.
  return keeps(move, at) ?? (below.trim() !== "" ? keeps([...move, apart], at) : null);
}

/** A line is not joined onto a task line: the save cannot tell that the task before and after is the same one once
 *  the tag has moved past a deleted line break (backend blockAnchors/mapping.ts), so the task and its date would go
 *  to the trash behind a line that still looks like a task. The first line break after the tag stays; the rest of the
 *  edit (whole lines it selected included) happens under it, and with nothing left to do the caret goes to the end of
 *  the task line. While an IME composes the edit goes through as it is (changing it under the IME garbles what it
 *  writes) and the tag is held with its line break taken: keepTaskTag puts the break back when the composition ends. */
const keepTaskLineBreak = EditorState.transactionFilter.of((tr) => {
  const event = tr.annotation(Transaction.userEvent);
  if (!tr.docChanged || !event || !["input", "delete"].some((e) => tr.isUserEvent(e)) || tr.startState.facet(blockTaskWords).length === 0) return tr;
  const changes: MarkdownChange[] = [];
  const broken: Span[] = [];
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    let from = fromA;
    const firstBreak = tr.startState.sliceDoc(fromA, toA).indexOf("\n");
    const tag = firstBreak < 0 ? null : taskTagBefore(tr.startState, fromA);
    if (tag && fromA >= tag.to) {
      const end = tr.changes.mapPos(tag.to, -1);
      const line = tr.newDoc.lineAt(end);
      if (line.text.slice(end - line.from).trim() !== "") {
        from = fromA + firstBreak + 1;
        broken.push(tag);
      }
    }
    changes.push({ from, to: toA, insert: inserted.toString() });
  });
  const tag = broken[0];
  if (!tag) return tr;
  if (tr.state.field(composingField, false)) {
    const now = broken.map((t) => ({ from: tr.changes.mapPos(t.from, 1), to: tr.changes.mapPos(t.to, -1) }));
    return [tr, { effects: taskLineBroken.of(now), sequential: true }];
  }
  const left = changes.filter((c) => c.from !== c.to || c.insert !== "");
  if (left.length === 0) return { selection: { anchor: tag.to }, scrollIntoView: true };
  const set = tr.startState.changes(left);
  // The caret follows what was typed, now under the line break.
  const typed = left.find((c) => c.insert !== "");
  const head = typed ? set.mapPos(typed.to, 1) : set.mapPos(tag.to, -1);
  return { changes: set, selection: { anchor: head }, userEvent: event, scrollIntoView: true };
});

const holdTaskTags = StateEffect.define<readonly HeldTag[]>();
/** Task tags (after the edit) whose line break an edit during a composition took. */
const taskLineBroken = StateEffect.define<readonly Span[]>();
const NO_TAGS: readonly HeldTag[] = [];

/** Task tags the person's edits have left mid-text while an IME composes: nothing moves until it ends. */
const heldTaskTags = StateField.define<readonly HeldTag[]>({
  create: () => NO_TAGS,
  update(held, tr) {
    for (const e of tr.effects) if (e.is(holdTaskTags)) return e.value;
    return tr.docChanged && held.length ? held.map((tag) => ({ ...tag, ...mapSpan(tag, tr)! })) : held;
  },
});

/** A task line stays a task while the person writes around its tag, which only counts at the end of its item
 *  (keepTagged), in the same transaction as their edit. Only their own edits, and only a tag that was in place. */
const keepTaskTag = EditorState.transactionFilter.of((tr) => {
  const taskWords = tr.startState.facet(blockTaskWords);
  const own = ["input", "delete", "move"].some((e) => tr.isUserEvent(e));
  if (taskWords.length === 0 || (tr.docChanged && !own)) return tr;
  const held: HeldTag[] = tr.startState.field(heldTaskTags).map((tag) => ({ ...tag, ...mapSpan(tag, tr)! }));
  const broke = tr.effects.flatMap((e) => (e.is(taskLineBroken) ? e.value : []));
  tr.changes.iterChanges((fromA) => {
    // Right after the tag, or further along the line under it (whose first marks may have changed nothing yet).
    const tag = taskTagBefore(tr.startState, fromA) ?? taskTagBefore(tr.startState, tr.startState.doc.lineAt(fromA).from);
    if (!tag) return;
    const now = { from: tr.changes.mapPos(tag.from, 1), to: tr.changes.mapPos(tag.to, -1) };
    if (held.some((h) => h.from === now.from) || tr.newDoc.sliceString(now.from, now.to) !== tr.startState.sliceDoc(tag.from, tag.to)) return;
    held.push(now);
  });
  for (const b of broke) {
    const h = held.find((t) => t.from === b.from);
    if (h) h.broke = true;
  }
  if (held.length === 0) return tr;
  if (tr.state.field(composingField, false)) return [tr, { effects: holdTaskTags.of(held), sequential: true }];
  const doc = tr.newDoc.toString();
  // A tag edited into something else is no longer the one that was held.
  const changes = held.flatMap((tag) => (endsWithTaskTag(tr.state, doc.slice(tag.from, tag.to)) ? keepTagged(doc, tag) ?? [] : []));
  return [tr, { changes, effects: holdTaskTags.of(NO_TAGS), sequential: true }];
});

const tooLongPanel = showPanel.compute([blockScanField], (state) => {
  if (!state.field(blockScanField).tooLong) return null;
  return () => {
    const dom = document.createElement("div");
    dom.className = "cm-block-too-long";
    dom.setAttribute("role", "status");
    dom.textContent = t("This note is too long for block tags. Tags written with {…} won't take effect until it is shorter.");
    return { dom, top: true };
  };
});

const blockTheme = EditorView.baseTheme({
  ".cm-block-tags": { display: "inline-flex", gap: "4px", verticalAlign: "baseline", marginLeft: "2px" },
  ".cm-block-tag": {
    fontSize: "0.8em", lineHeight: "1.4", padding: "0 6px", borderRadius: "999px",
    background: "var(--ac-accent-soft)", color: "var(--ac-accent)",
  },
  ".cm-block-task-icon": { display: "inline-flex", verticalAlign: "text-bottom", opacity: "0.45", color: "var(--ac-muted)" },
  ".cm-block-tags-raw": { color: "var(--ac-muted)" },
  ".cm-block-range": { boxShadow: "inset 2px 0 0 rgba(127,127,127,0.35)" },
  ".cm-block-too-long": { padding: "6px 10px", fontSize: "13px", color: "var(--ac-muted)", borderBottom: "1px solid var(--ac-line)" },
});

/** A full-width `｛｛task｝｝` the person typed is written `{{task}}`, so that what is saved is half-width. Waits for an
 *  IME to finish. Each brace is one code unit, so nothing else moves. Full-width braces that are not a function stay. */
const halfWidthFunctions = EditorState.transactionFilter.of((tr) => {
  if (tr.annotation(Transaction.remote) || ["undo", "redo"].some((e) => tr.isUserEvent(e))) return tr;
  const wasComposing = tr.startState.field(composingField, false) === true;
  if (tr.state.field(composingField, false) === true || !(tr.docChanged || wasComposing)) return tr;
  const ends: number[] = [];
  if (wasComposing) ends.push(tr.newSelection.main.head);
  else tr.changes.iterChanges((_fa, _ta, _fb, toB, inserted) => { if (inserted.toString().includes("｝")) ends.push(toB); });
  const changes: { from: number; to: number; insert: string }[] = [];
  const seen = new Set<number>();
  for (const at of ends) {
    const line = tr.newDoc.lineAt(at);
    if (seen.has(line.number) || !line.text.includes("｝")) continue;
    seen.add(line.number);
    for (const g of trailingGroups(line.text, 0, line.text.trimEnd().length)) {
      if (!g.fn) continue;
      for (const i of [g.from, g.from + 1, g.to - 2, g.to - 1]) {
        const half = line.text[i] === "｛" ? "{" : line.text[i] === "｝" ? "}" : null;
        if (half) changes.push({ from: line.from + i, to: line.from + i + 1, insert: half });
      }
    }
  }
  return changes.length === 0 ? tr : [tr, { changes, sequential: true }];
});

/** The block-node display for the note editor. */
export const editorBlocks: Extension = [
  blockScanField, composingField, trackComposing, halfWidthFunctions, reparseAfterPause, blockDecorations, protectTaskTag, boxWithTaskTag, heldTaskTags, keepTaskTag, keepTaskLineBreak, tooLongPanel, blockTheme,
];
