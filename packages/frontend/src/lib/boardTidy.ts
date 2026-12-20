// "Tidy up" for a board: cards whose notes are parent and sub-note — by the
// note's own place or by a shortcut (lib/boardLinks) — are laid out in layers
// from left to right (lib/boardLayered), every other card goes into the grid
// below them (lib/cardGeometry). Pure: the caller saves the positions as one
// write, which is one step in the board's history.

import type { CanvasNodeEntry, CanvasSection } from "./api";
import type { ContentNode, NotePointer } from "@onden/contract";
import { compareChildren } from "./childOrder";
import { cardLayoutHeight, type CardDisplaySettings } from "./cardDisplay";
import { DEFAULT_CARD_H, DEFAULT_CARD_W, arrangedSlot } from "./cardGeometry";
import { cardsInSection } from "./sectionCarry";
import { TREE_ROW_GAP } from "./boardTree";
import { boardLinks } from "./boardLinks";
import { layoutLayered } from "./boardLayered";

const MARGIN = 80;
/** Space between the last tree and the grid of unrelated cards. */
const GRID_AFTER_TREES = 120;
/** Column gap: wide enough for the parent line's trunk (lib/parentEdgePath). */
const TREE_COL_GAP = 80;
/** Space between two groups of linked cards stacked one under the other. */
const GROUP_GAP = 100;

/** Reading order: top to bottom, cards within half a card height count as one row. */
function byReadingOrder(a: CanvasNodeEntry, b: CanvasNodeEntry): number {
  const dy = (a.y ?? 0) - (b.y ?? 0);
  return Math.abs(dy) > DEFAULT_CARD_H / 2 ? dy : (a.x ?? 0) - (b.x ?? 0);
}

/**
 * New top-left of every card that tidy-up moves. Cards inside a section stay
 * where they are (tidying must not pull them out of their group); the rest start
 * below the sections. Cards linked as parent and sub-note (own place or
 * shortcut, both cards movable) are laid out in layers; the others wait in the grid.
 */
export function tidyPositions({ cards, notes, pointers = [], display, sections = [], folded }: {
  cards: readonly CanvasNodeEntry[];
  notes: readonly ContentNode[];
  pointers?: readonly NotePointer[];
  display: CardDisplaySettings;
  sections?: readonly CanvasSection[];
  /** Per parent, how many sub-notes this board folds into a "+N" card (a tree board, `useBoardTree`).
   *  They make the parent wide like drawn ones do; sub-notes that are simply not on the board do not. */
  folded?: ReadonlyMap<string, number>;
}): Map<string, { x: number; y: number }> {
  const inSection = new Set(sections.flatMap((section) => cardsInSection(section, [...cards], display).map((card) => card.nodeId)));
  const movable = cards.filter((card) => !inSection.has(card.nodeId)).sort(byReadingOrder);
  const cardById = new Map(movable.map((card) => [card.nodeId, card]));
  const noteById = new Map(notes.map((note) => [note.id, note]));

  const links = boardLinks({ cardIds: cardById.keys(), notes, pointers });
  const childNotes = new Map<string, ContentNode[]>();
  for (const link of links) {
    const note = noteById.get(link.childId);
    if (!note) continue;
    const list = childNotes.get(link.parentId);
    if (list) list.push(note); else childNotes.set(link.parentId, [note]);
  }
  const children = new Map([...childNotes].map(([parent, list]) => [parent, list.sort(compareChildren).map((note) => note.id)]));
  const linked = new Set(links.flatMap((link) => [link.parentId, link.childId]));

  const sizeOf = (id: string) => {
    const card = cardById.get(id)!;
    return { width: card.width ?? DEFAULT_CARD_W, height: cardLayoutHeight(display, card) };
  };
  const layered = layoutLayered({
    ids: movable.map((card) => card.nodeId).filter((id) => linked.has(id)),
    children, unseen: folded, sizeOf, colGap: TREE_COL_GAP, rowGap: TREE_ROW_GAP, groupGap: GROUP_GAP,
  });

  const sectionBottom = sections.reduce((low, section) => Math.max(low, section.y + section.height), -Infinity);
  const originY = Number.isFinite(sectionBottom) ? sectionBottom + MARGIN : MARGIN;
  const out = new Map<string, { x: number; y: number }>();
  for (const [id, at] of layered.positions) out.set(id, { x: Math.round(at.x) + MARGIN, y: Math.round(at.y) + originY });

  // Everything without a link goes in the grid.
  const loose = movable.filter((card) => !out.has(card.nodeId));
  const gridTop = layered.positions.size > 0 ? layered.bottom + originY + GRID_AFTER_TREES : originY;
  loose.forEach((card, i) => {
    const slot = arrangedSlot(i);
    out.set(card.nodeId, { x: slot.x, y: slot.y - MARGIN + gridTop });
  });
  return out;
}
