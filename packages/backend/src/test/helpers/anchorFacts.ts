// The anchors of a body version as the merge core takes them (spine/stampedMerge/body.ts AnchorFact), and the one mover it is given: the product's own
// services/blockAnchors/mapping.ts `moveAnchorFacts` (moveAnchors with every position trusted and no find budget).
import { anchorStateOfFact, moveAnchorFacts, type AnchorState } from "../../services/blockAnchors/mapping.js";
import type { AnchorFact } from "../../spine/stampedMerge/body.js";
import type { MoveAnchorsFn } from "../../spine/stampedMerge/anchorMerge.js";
import type { Stored } from "./anchorPath.js";

export const factOf = (a: Pick<AnchorState, "anchorId" | "span" | "quote" | "status" | "candidate" | "recoveryPending">): AnchorFact => ({
  anchorId: a.anchorId, status: a.status, from: a.span.from, to: a.span.to, candidate: a.candidate ? { ...a.candidate } : null,
  quote: a.quote.text, prefix: a.quote.prefix, suffix: a.quote.suffix, recoveryPending: a.recoveryPending,
});
export const anchorStateOf = anchorStateOfFact;
export const factsOf = (stored: readonly Stored[]): AnchorFact[] => stored.map(factOf).sort((x, y) => (x.anchorId < y.anchorId ? -1 : 1));

export const moveFacts: MoveAnchorsFn = moveAnchorFacts;
