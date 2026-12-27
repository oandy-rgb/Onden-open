import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, type LucideIcon } from "lucide-react";
import { useT } from "../lib/i18n";
import type { PlaceChoice, PlaceEntry, PlaceGroup } from "../lib/placeGroups";
import { recentPlaces, rememberPlace } from "../lib/recentPlaces";
import { spaceLabel } from "../lib/spaces";
import { spaceIcon } from "./spaceIcon";
import { rankByTitle } from "../lib/noteSearch";
import { isImeComposing } from "../lib/keys";
import { Button, Chip, SearchField, keepFocus } from "./ui";
import "./PlacePicker.css";
import EmptyState from "./EmptyState";

// The one screen for "where does this go": search on top; under it the places
// used lately, then each space's top level and notes (or tags) as a tree whose
// branches start closed, except the current place and the way to it. Searching lists
// the matches flat, each with its parent's title, by the rule of lib/noteSearch
// rankByTitle: the exact title first, the letters in order with gaps last.
// What is offered is decided by the caller (lib/placeGroups); a pick is
// reported as { spaceId, parentId } and the caller decides what it writes.
//   • "here"   (Move to…): `current` is where the note is now — marked, not pickable;
//   • "chosen" (放在…):    `current` is the choice so far — checked, and may be picked again.
// A caller that adds several (the AI's reach) names those already in `checked`: checked, and not pickable.
// ↑/↓ move, ←/→ close and open a branch, Enter picks, Esc closes.

const SEARCH_LIMIT = 50;
/** Rows of one space's tree: only open branches count, so this is for a space with very many top-level notes.
 *  Each space has its own, so a long one never pushes the next one out. */
const TREE_LIMIT = 200;
/** All spaces' trees together, so many long spaces do not draw thousands of rows; every space still shows its first TREE_SPACE_MIN. */
const TREE_TOTAL_LIMIT = 1000;
const TREE_SPACE_MIN = 10;
const RECENT_LIMIT = 5;
const MAX_INDENT_DEPTH = 3;

type Row = {
  key: string;
  spaceId: string | null;
  parentId: string | null;
  title: string;
  hint?: string;
  /** 1 = a group's top. Only tree rows have one. */
  level?: number;
  /** Set on a row with places below it: whether they are showing. */
  open?: boolean;
  /** Its siblings in the tree and its place among them, for a screen reader. */
  siblings?: Row[];
  position?: number;
};
type Section = { key: string; label: string; icon?: LucideIcon; rows: Row[] };

type Props = {
  groups: PlaceGroup[];
  current: PlaceChoice | null;
  currentMark: "here" | "chosen";
  /** Accessible name and placeholder of the search field. */
  searchLabel: string;
  /** Grey line under the search: where it is now. Left out when creating. */
  where?: string;
  /** What each group's top row is called (default 「最上層」): quick capture calls it 收件匣.
   *  null: the choice is a note, so there is no top row. */
  topLabel?: string | null;
  /** Ids already added: checked, and not pickable. */
  checked?: ReadonlySet<string>;
  /** Accessible name of the list (default: where it can go). */
  listLabel?: string;
  /** What is said when nothing matches (default: no places match). */
  emptyText?: string;
  onPick: (choice: PlaceChoice) => void;
  onClose: () => void;
};

/** The branches open before anyone touches an arrow: the way to the current place `id`, and the place itself. */
function branchesHolding(groups: readonly PlaceGroup[], id: string | null | undefined): Set<string> {
  const path: string[] = [];
  for (const group of groups) {
    for (const entry of group.entries) {
      path.length = entry.depth;
      if (entry.parentId === id) return new Set([...path, entry.parentId]);
      path.push(entry.parentId);
    }
  }
  return new Set();
}

/** The entries that show: everything below a closed branch is left out. */
function visibleEntries(entries: readonly PlaceEntry[], isOpen: (id: string) => boolean): Array<{ entry: PlaceEntry; open?: boolean }> {
  const out: Array<{ entry: PlaceEntry; open?: boolean }> = [];
  let closedAt = Infinity;
  entries.forEach((entry, i) => {
    if (entry.depth > closedAt) return;
    const branch = (entries[i + 1]?.depth ?? 0) > entry.depth;
    const open = branch ? isOpen(entry.parentId) : undefined;
    closedAt = open === false ? entry.depth : Infinity;
    out.push({ entry, open });
  });
  return out;
}

/** A group's React key and row-key prefix. Two groups can both lack a space (the notes of a lone space, and a
 *  labelled group such as the tags): the label keeps them apart, or React keeps the earlier section on screen. */
const placeGroupKey = (group: PlaceGroup) => `${group.space?.id ?? "none"}${group.label ? `:${group.label}` : ""}`;

/** The places whose title matches `q`, under their group, the group with the best match first.
 *  A space's top level is found by the space's name, as 「空間 › 最上層」. */
function searchPlaces(groups: readonly PlaceGroup[], q: string, top: string | null): { found: Map<PlaceGroup, Row[]>; truncated: boolean } {
  const candidates = groups.flatMap((group) => {
    const spaceId = group.space?.id ?? null;
    const key = placeGroupKey(group);
    const rows: Array<{ group: PlaceGroup; name: string; row: Row }> = group.entries.map((e) => ({
      group, name: e.title, row: { key: `${key}:${e.parentId}`, spaceId, parentId: e.parentId, title: e.title, hint: e.parentTitle },
    }));
    if (top !== null && group.space) {
      const name = spaceLabel(group.space);
      rows.unshift({ group, name, row: { key: `${key}:top`, spaceId, parentId: null, title: `${name} › ${top}` } });
    }
    return rows;
  });
  const found = new Map<PlaceGroup, Row[]>();
  let notes = 0;
  for (const { group, row } of rankByTitle(q, candidates, (c) => c.name)) {
    if (row.parentId !== null && ++notes > SEARCH_LIMIT) continue;
    const rows = found.get(group);
    if (rows) rows.push(row); else found.set(group, [row]);
  }
  return { found, truncated: notes > SEARCH_LIMIT };
}

/** Say which rows are siblings (a flat list of treeitems with aria-level). */
function numberSiblings(rows: Row[]): Row[] {
  const sets: Row[][] = [];
  for (const row of rows) {
    const depth = row.level! - 1;
    sets.length = depth + 1;
    const set = (sets[depth] ??= []);
    set.push(row);
    row.siblings = set;
    row.position = set.length;
  }
  return rows;
}

export function PlacePicker({ groups, current, currentMark, searchLabel, where, topLabel, checked, listLabel, emptyText, onPick, onClose }: Props) {
  const t = useT();
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  // Hovering a half-visible row only highlights it; scrolling it into view is for the keys (a hover that
  // scrolled the list moved the row out from under the pointer).
  const followActive = useRef(true);
  const [query, setQuery] = useState("");
  // null until the person moves: then it is the first row below the places used lately, so Enter on opening
  // does what it did without them.
  const [active, setActive] = useState<number | null>(null);
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  // Read once: the list does not reorder under the finger.
  const [recentIds] = useState(recentPlaces);
  const q = query.trim().toLowerCase();
  const searching = q !== "";
  const openByDefault = useMemo(() => branchesHolding(groups, current?.parentId), [groups, current?.parentId]);
  const top = topLabel === null ? null : topLabel ?? t("Top level");
  const here = current && currentMark === "here" ? current : null;

  // The places used lately that are offered here, newest first.
  const recent = useMemo(() => {
    const offered = new Map<string, Row>();
    for (const group of groups) {
      for (const entry of group.entries) {
        offered.set(entry.parentId, { key: `recent:${entry.parentId}`, spaceId: group.space?.id ?? null, parentId: entry.parentId, title: entry.title, hint: entry.parentTitle });
      }
    }
    return recentIds.flatMap((id) => (id !== here?.parentId && offered.get(id)) || []).filter((_, i) => i < RECENT_LIMIT);
  }, [groups, recentIds, here?.parentId]);

  const search = searching ? searchPlaces(groups, q, top) : null;
  let truncated = search?.truncated ?? false;
  const sections: Section[] = [];
  if (!searching && recent.length > 0) sections.push({ key: "recent", label: t("Recently used"), rows: recent });
  // Tree rows drawn so far, and the spaces still to come: each of those keeps its share of the total.
  let drawn = 0;
  let after = groups.length;
  for (const group of search ? search.found.keys() : groups) {
    after--;
    const space = group.space;
    const spaceId = space?.id ?? null;
    const key = placeGroupKey(group);
    let rows = search?.found.get(group);
    if (!rows) {
      const visible = visibleEntries(group.entries, (id) => toggled.get(id) ?? openByDefault.has(id));
      const limit = Math.min(TREE_LIMIT, Math.max(TREE_SPACE_MIN, TREE_TOTAL_LIMIT - drawn - after * TREE_SPACE_MIN));
      if (visible.length > limit) truncated = true;
      drawn += Math.min(visible.length, limit);
      rows = visible.filter((_, i) => i < limit).map(({ entry, open }) => (
        { key: `${key}:${entry.parentId}`, spaceId, parentId: entry.parentId, title: entry.title, level: entry.depth + 1, open }));
      if (top !== null) rows.unshift({ key: `${key}:top`, spaceId, parentId: null, title: top, level: 1 });
      numberSiblings(rows);
    }
    if (rows.length === 0) continue;
    const label = group.label ?? (space ? spaceLabel(space) : sections.length > 0 && !searching ? t("All places") : "");
    sections.push({ key, label: groups.length > 1 || sections.length > 0 ? label : "", icon: space ? spaceIcon(space) : undefined, rows });
  }
  const options = sections.flatMap((s) => s.rows);
  const first = !searching && recent.length > 0 && options.length > recent.length ? recent.length : 0;
  const index = Math.min(active ?? first, Math.max(options.length - 1, 0));

  // The current place is marked wherever it shows, in the recent list and in the tree alike.
  const isCurrent = (row: Row) => current !== null && current.parentId === row.parentId && current.spaceId === row.spaceId;
  const isAdded = (row: Row) => row.parentId !== null && !!checked?.has(row.parentId);
  const choose = (row: Row) => {
    if (isAdded(row) || (isCurrent(row) && currentMark === "here")) return;
    if (row.parentId) rememberPlace(row.parentId);
    onPick({ spaceId: row.spaceId, parentId: row.parentId });
  };
  const toggle = (row: Row) => setToggled((was) => new Map(was).set(row.parentId!, !row.open));

  // ←/→ as in any tree, while there is no text for them to move through.
  function treeKeys(e: KeyboardEvent<HTMLInputElement>) {
    if (query || isImeComposing(e) || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    const row = options[index];
    if (!row?.level) return;
    e.preventDefault();
    if (e.key === "ArrowRight") {
      if (row.open === false) toggle(row);
      else if (row.open) setActive(index + 1);
    } else if (row.open) toggle(row);
    else {
      for (let i = index - 1; i >= 0; i--) {
        if (options[i]!.level! < row.level) { setActive(i); break; }
      }
    }
  }

  useEffect(() => {
    if (!followActive.current) { followActive.current = true; return; }
    listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [index]);

  let at = 0;
  const renderRow = (row: Row): ReactNode => {
    const i = at++;
    const isHere = isCurrent(row);
    const added = isAdded(row);
    return (
      <li key={row.key} id={`${listId}-${i}`} data-index={i} role={searching ? "option" : "treeitem"}
        aria-selected={i === index}
        aria-level={row.level ?? (searching ? undefined : 1)}
        aria-setsize={row.siblings?.length}
        aria-posinset={row.position}
        aria-expanded={row.open}
        aria-current={isHere ? "location" : undefined}
        aria-checked={added || undefined}
        aria-disabled={added || (isHere && currentMark === "here") ? true : undefined}
        // Named by its title and notes, not by the arrow inside it.
        aria-labelledby={`${listId}-${i}-text`}
        className={["place-picker-row", row.level && "in-tree", i === index && "active", isHere && currentMark === "here" && "is-here"].filter(Boolean).join(" ")}
        style={{ "--depth": Math.min((row.level ?? 1) - 1, MAX_INDENT_DEPTH) } as CSSProperties}
        onMouseMove={() => { if (i !== index) { followActive.current = false; setActive(i); } }}
        // Keep focus in the search field while a row is pressed.
        onMouseDown={keepFocus}
        onClick={() => choose(row)}>
        {row.level && (row.open === undefined
          ? <span className="place-picker-toggle" aria-hidden="true" />
          : (
            <Button variant="icon" className="place-picker-toggle" tabIndex={-1} onMouseDown={keepFocus}
              aria-label={row.open ? t("Hide what is under “{title}”", { title: row.title }) : t("Show what is under “{title}”", { title: row.title })}
              onClick={(e) => { e.stopPropagation(); setActive(i); toggle(row); }}>
              {row.open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
            </Button>
          ))}
        <span className="place-picker-text" id={`${listId}-${i}-text`}>
          <span className="place-picker-label">{row.title}</span>
          {row.hint && <span className="place-picker-hint">{row.hint}</span>}
        </span>
        {isHere && currentMark === "here" && <Chip>{t("Current place")}</Chip>}
        {(added || (isHere && currentMark === "chosen")) && <Check size={16} aria-hidden="true" />}
      </li>
    );
  };

  return (
    <div className="place-picker">
      <SearchField
        autoFocus
        className="place-picker-input"
        role="combobox"
        label={searchLabel}
        aria-haspopup={searching ? "listbox" : "tree"}
        aria-expanded={options.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={options.length > 0 ? `${listId}-${index}` : undefined}
        value={query}
        // Cleared, it is as when it opened.
        onValueChange={(v) => { setQuery(v); setActive(v.trim() ? 0 : null); }}
        onKeyDown={treeKeys}
        nav={{ count: options.length, active: index, onActive: setActive, onPick: (i) => { const row = options[i]; if (row) choose(row); } }}
        onEscape={onClose}
      />
      {where && <p className="place-picker-where">{where}</p>}
      {options.length > 0 ? (
        // Not a Tab stop (a browser makes a scrolling list one): the arrows move from the search field.
        <ul ref={listRef} id={listId} tabIndex={-1} className="place-picker-options" role={searching ? "listbox" : "tree"} aria-label={listLabel ?? t("Where it can go")}>
          {sections.map((section) => section.label ? (
            <li key={section.key} role="group" aria-label={section.label}>
              <div className="place-picker-heading" aria-hidden="true" onMouseDown={keepFocus}>
                {section.icon && <section.icon size={12} />} {section.label}
              </div>
              <ul role="none">{section.rows.map(renderRow)}</ul>
            </li>
          ) : section.rows.map(renderRow))}
        </ul>
      ) : (
        <EmptyState size="inline" role="status" title={emptyText ?? t("No places match")} />
      )}
      {truncated && <p className="place-picker-more">{t("Type to narrow the list")}</p>}
    </div>
  );
}
