// The two switches of the paragraph merge, both on: docs/architecture/proposals/eg-walker-step3-2026-12-24.md §3.
// The view of two heads is computed by every node for itself, so it is a merge rule: it is on while CURRENT_BODY_MERGE_RULE
// (services/eventLog/bodyMerge.ts) is PARAGRAPH_MERGE_RULE or paragraphs.ts MOVED_MERGE_RULE, which takes a new data shape, as any rule.
// A save's merge is computed once and stored as a write, so it needs no rule. The way back to lines is §6 of the proposal.
export const PARAGRAPH_MERGE_RULE = 5;
export const SAVE_MERGES_BY_PARAGRAPH: boolean = true;
