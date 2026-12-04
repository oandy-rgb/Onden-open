// "Tidy up" for a board: cards whose notes are parent and sub-note become a
// left-to-right tree (lib/treeLayout), every other card goes into the grid
// below the trees (lib/cardGeometry). Pure: the caller saves the positions as
// one write, which is one step in the board's history.

import type { CanvasNodeEntry, CanvasSection, ContentNode } from "./api";
import { compareChildren } from "./childOrder";
import { cardLayoutHeight, type CardDisplaySettings } from "./cardDisplay";
import { DEFAULT_CARD_H, DEFAULT_CARD_W, arrangedSlot } from "./cardGeometry";
import { cardsInSection } from "./sectionCarry";
import { TREE_ROW_GAP } from "./boardTree";
import { layoutForest } from "./treeLayout";

const MARGIN = 80;
/** Space between the last tree and the grid of unrelated cards. */
const GRID_AFTER_TREES = 120;
/** Trees column gap: wide enough for the parent line's trunk (lib/parentEdgePath). */
const TREE_COL_GAP = 80;

/** Reading order: top to bottom, cards within half a card height count as one row. */
function byReadingOrder(a: CanvasNodeEntry, b: CanvasNodeEntry): number {
  const dy = (a.y ?? 0) - (b.y ?? 0);
  return Math.abs(dy) > DEFAULT_CARD_H / 2 ? dy : (a.x ?? 0) - (b.x ?? 0);
}

/**
 * New top-left of every card that tidy-up moves. Cards inside a section stay
 * where they are (tidying must not pull them out of their group); the rest start
 * below the sections. A card whose note's parent is also a movable card on the
 * board hangs under it; the others, if they have no sub-note card either,
 * wait in the grid.
 */
export function tidyPositions({ cards, notes, display, sections = [] }: {
  cards: readonly CanvasNodeEntry[];
  notes: readonly ContentNode[];
  display: CardDisplaySettings;
  sections?: readonly CanvasSection[];
}): Map<string, { x: number; y: number }> {
  const inSection = new Set(sections.flatMap((section) => cardsInSection(section, [...cards], display).map((card) => card.nodeId)));
  const movable = cards.filter((card) => !inSection.has(card.nodeId)).sort(byReadingOrder);
  const cardById = new Map(movable.map((card) => [card.nodeId, card]));
  const noteById = new Map(notes.map((note) => [note.id, note]));

  const childNotes = new Map<string, ContentNode[]>();
  const hasParentCard = new Set<string>();
  for (const card of movable) {
    const note = noteById.get(card.nodeId);
    const parentId = note?.parent_id;
    if (!note || !parentId || parentId === card.nodeId || !cardById.has(parentId)) continue;
    hasParentCard.add(card.nodeId);
    const list = childNotes.get(parentId);
    if (list) list.push(note); else childNotes.set(parentId, [note]);
  }
  const childIds = new Map([...childNotes].map(([parent, list]) => [parent, list.sort(compareChildren).map((note) => note.id)]));

  const roots = movable.filter((card) => !hasParentCard.has(card.nodeId) && childIds.has(card.nodeId)).map((card) => card.nodeId);
  const sizeOf = (id: string) => {
    const card = cardById.get(id)!;
    return { width: card.width ?? DEFAULT_CARD_W, height: cardLayoutHeight(display, card) };
  };
  const forest = layoutForest({ roots, childIds, sizeOf, colGap: TREE_COL_GAP, rowGap: TREE_ROW_GAP });

  const sectionBottom = sections.reduce((low, section) => Math.max(low, section.y + section.height), -Infinity);
  const originY = Number.isFinite(sectionBottom) ? sectionBottom + MARGIN : MARGIN;
  const out = new Map<string, { x: number; y: number }>();
  for (const [id, at] of forest.positions) out.set(id, { x: Math.round(at.x) + MARGIN, y: Math.round(at.y) + originY });

  // Everything the trees did not reach (no relation, or a parent loop) goes in the grid.
  const loose = movable.filter((card) => !out.has(card.nodeId));
  const gridTop = forest.positions.size > 0 ? forest.bottom + originY + GRID_AFTER_TREES : originY;
  loose.forEach((card, i) => {
    const slot = arrangedSlot(i);
    out.set(card.nodeId, { x: slot.x, y: slot.y - MARGIN + gridTop });
  });
  return out;
}
