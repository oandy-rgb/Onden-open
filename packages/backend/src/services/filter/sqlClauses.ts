// Shared filter-clause SQL compiler — the one operator set + one clause builder
// for the SQL query paths (executeView saved-views AND the onden-query block),
// which used to hand-roll divergent SQL. Step 1 of the query-dialect
// unification (doc 08): collapse the two SQL dialects onto this.
//
// A clause is { field, op, value }. A built-in column (title/slug/dates/sort)
// filters directly on content_nodes; anything else is a node_attributes filter
// via a correlated EXISTS so a missing attribute doesn't silently exclude the
// node (except nempty, which requires presence). Everything is parameterised —
// no value ever reaches the query string. The caller passes its table alias and
// its already-started params array; we append conditions + params in place,
// continuing the parameter numbering.
//
// (The in-memory AND/OR/NOT tree evaluator — basesEval — is the frontend's
// client-side presentational path; it now lives only in packages/frontend and
// is not a trust boundary. This module covers the flat, AND-composed SQL
// filters that ARE trust boundaries.)

import { BUILT_IN_FIELDS, isCalendarDate, isCalendarDay, NUMBER_PATTERN, type FilterOpName } from "@onden/markdown";
import { containsPattern } from "../../utils.js";
import { addDays, dayStartInstant, sqlLocalDate, sqlWallDate } from "../../localDay.js";
import { numericValueSql } from "../attributeNumber.js";
import { sqlIdentifier } from "../../sqlText.js";

// Range comparisons (gt/gte/lt/lte) use typed comparison via the value_type guards
// below (numeric / date); an attribute range whose value is neither matches
// nothing. Built-in text columns (title/slug) compare lexicographically.
export type FilterOp = FilterOpName;

export interface FilterClause {
  field: string;
  op: FilterOp;
  value?: string;
  /** `field` is a note property even when a built-in column has that name. */
  property?: boolean;
}

// Range ops → SQL comparator.
const RANGE_OPS: Record<string, string> = { gt: ">", gte: ">=", lt: "<", lte: "<=" };

// A range value is numeric by the same grammar a stored number has; the row
// side reads through numericValueSql (../attributeNumber.ts).
const NUMBER_RE = new RegExp(NUMBER_PATTERN);

// Built-in columns stored already-typed: a comparison (eq/ne/range) casts the
// (text) param to the column type and compares on the typed column directly.
// Built-ins not listed (title/slug) compare as text. `accepts` is the one test
// of a value the cast takes: a saved view is refused one it fails
// (tagViews.ts), and a stored or query-block clause that fails it matches
// nothing instead of failing the cast (a 500 on every run).
const TYPED_BUILT_INS: Record<string, { cast: string; accepts: (value: string) => boolean; expects: string }> = {
  updated_at: { cast: "timestamptz", accepts: isCalendarDate, expects: "a date (YYYY-MM-DD, optionally with a time)" },
  created_at: { cast: "timestamptz", accepts: isCalendarDate, expects: "a date (YYYY-MM-DD, optionally with a time)" },
};

/** Ops that compare the value as the column's type (contains/empty/nempty read text). */
const TYPED_OPS = new Set<FilterOp>(["eq", "ne", "gt", "gte", "lt", "lte"]);

// The one date read of an attribute value, as SQL (numericValueSql's twin): the
// value of the node_attributes row aliased `alias` as timestamptz when its
// value_type is 'date' and Postgres can read it, else NULL — so a stray value
// drops out of a range comparison (NULL <op> x is unknown) instead of failing
// the cast. The shape test alone lets 2026-02-30 through, so the cast sits in a
// CASE behind pg_input_is_valid (a guard AND-ed beside the cast has no
// evaluation order). Writes type a date only by @onden/markdown isCalendarDate,
// so such a row is not expected; one written by other means must not turn
// every run of the view into a 500.
const DATE_GUARD = "^[0-9]{4}-[0-9]{2}-[0-9]{2}";
const dateValueSql = (alias: string) =>
  `(CASE WHEN ${alias}.value_type = 'date' AND ${alias}.value ~ '${DATE_GUARD}'
      AND pg_input_is_valid(${alias}.value, 'timestamptz') THEN ${alias}.value::timestamptz END)`;

// Multi-value attributes (D117): a list is one stored value, a JSON array of
// strings (@onden/markdown attributeValues). eq and ne read it by its
// elements — `authors eq Alice` matches `["Alice","Bob"]` — as the app's
// compareAttribute does. The jsonb cast sits inside a CASE behind the shape
// test, so a value that only starts with "[" ("[draft") is plain text and
// never reaches the cast. A list's rows are value_type 'text' (or node_ref), so
// the typed range arms below never see one. Other ops (contains, empty) still
// read the stored string. A list stored before unstorable characters were cleaned (systemAttributes.ts) can
// hold an escape jsonb refuses (U+0000, half a surrogate pair), which failed the whole view: those are left
// out before the cast. The pattern takes escaped backslashes and whole pairs first, and puts them back.
const storableJsonSql = (value: string) =>
  `regexp_replace(${value}, '(\\\\\\\\)|(\\\\ud[89ab][0-9a-f]{2}\\\\ud[c-f][0-9a-f]{2})|\\\\u(0000|d[89a-f][0-9a-f]{2})', '\\1\\2', 'gi')::jsonb`;
const equalsValueSql = (param: string) =>
  `(na.value = ${param} OR (CASE WHEN left(na.value, 1) = '[' AND na.value IS JSON ARRAY
      THEN EXISTS (SELECT 1 FROM jsonb_array_elements_text(${storableJsonSql("na.value")}) AS el(v) WHERE el.v = ${param})
      ELSE FALSE END))`;

// A bare date (YYYY-MM-DD) compared with a date is a workspace day, not the
// instant of its UTC midnight (docs/architecture/workspace-query.md 「日期」):
// the day runs from its start (the workspace zone and day-start hour,
// localDay.ts) to the next day's start. Before this, `updated_at eq
// 2026-11-14` asked for the one instant 2026-11-14T00:00Z and was always
// empty, while History and the agenda already cut days on the workspace clock.
const DAY_OPS = new Set<FilterOp>(["eq", "ne", "gt", "gte", "lt", "lte"]);
const isDayComparison = (f: FilterClause) => DAY_OPS.has(f.op) && isCalendarDay(f.value ?? "");

/** A built-in timestamptz column against the workspace day `day`, as a range on
 *  the column itself (so an index on it still serves). The two bounds are bound
 *  parameters, found by localDay.dayStartInstant (DST-safe). 9999-12-31 has no
 *  next day a date can write (addDays gives five digits): it runs to infinity. */
function builtInDaySql(column: string, op: FilterOp, day: string, params: unknown[]): string {
  const at = (d: string) => { if (!isCalendarDay(d)) return "'infinity'::timestamptz"; params.push(dayStartInstant(d).toISOString()); return `$${params.length}::timestamptz`; };
  switch (op) {
    case "eq": return `(${column} >= ${at(day)} AND ${column} < ${at(addDays(day, 1))})`;
    case "ne": return `(${column} < ${at(day)} OR ${column} >= ${at(addDays(day, 1))})`;
    case "lt": return `${column} < ${at(day)}`;
    case "lte": return `${column} < ${at(addDays(day, 1))}`;
    case "gt": return `${column} >= ${at(addDays(day, 1))}`;
    default: return `${column} >= ${at(day)}`; // gte
  }
}

// The workspace day of a date attribute row `alias`, as SQL `date` (NULL when it
// is no date, as dateValueSql): a bare date is its own day; a wall-clock time
// with no zone ("2026-11-14T03:00") is read in the workspace zone, so before
// the start hour it is the day before; a time with a zone is an instant.
const ZONED_RE = "(Z|[+-][0-9]{2}:?[0-9]{2})$";
const dayValueSql = (alias: string) =>
  `(CASE WHEN ${alias}.value_type = 'date' AND ${alias}.value ~ '${DATE_GUARD}'
      AND pg_input_is_valid(${alias}.value, 'timestamptz') THEN
      CASE WHEN ${alias}.value ~ '${DATE_GUARD}$' THEN ${alias}.value::date
           WHEN ${alias}.value ~ '${ZONED_RE}' THEN ${sqlLocalDate(`${alias}.value::timestamptz`)}
           ELSE ${sqlWallDate(`${alias}.value::timestamp`)} END END)`;

/** A filter tree whose names are already looked up (matchSql.ts resolveMatch): groups of clauses, and the few
 *  predicates on `n` that are not a field comparison. */
export type ResolvedMatch =
  | FilterClause
  | { all: ResolvedMatch[] }
  | { any: ResolvedMatch[] }
  | { none: ResolvedMatch[] }
  | { always: boolean }
  /** Carries one of these tags. */
  | { tagIds: string[] }
  /** Is one of these notes. */
  | { noteIds: string[] }
  | { changedBy: string; when: "recent" | "last" }
  /** Changed at or after this instant (ISO), by the change time `published` reads. */
  | { changedSince: string; published: boolean };

/** When the note `n` last changed, as the app is told it (nodeRowProjection: whole seconds of its newest event). */
export const CHANGED_AT_SQL = `(SELECT date_trunc('second', max(m.last_event_at)) FROM node_event_meta m WHERE m.node_id = n.id::text)`;
/** The same as the site's reader is told it: the note's updated_at. */
export const PUBLISHED_CHANGED_AT_SQL = `date_trunc('milliseconds', n.updated_at)`;

/** One node of a resolved tree as a predicate on `alias`; appends its parameters. */
function matchNodeSql(match: ResolvedMatch, params: unknown[], alias: string): string {
  const join = (items: ResolvedMatch[], op: "AND" | "OR", empty: string): string =>
    items.length === 0 ? empty : `(${items.map((item) => matchNodeSql(item, params, alias)).join(` ${op} `)})`;
  if ("field" in match) {
    const where: string[] = [];
    appendFilterClauses([match], where, params, alias);
    return where[0]!;
  }
  if ("all" in match) return join(match.all, "AND", "TRUE");
  if ("any" in match) return join(match.any, "OR", "FALSE");
  // A comparison with a missing value is unknown in SQL; inside NOT it has to read as false, as the app reads it.
  if ("none" in match) return `NOT COALESCE(${join(match.none, "OR", "FALSE")}, FALSE)`;
  if ("always" in match) return match.always ? "TRUE" : "FALSE";
  if ("tagIds" in match) {
    params.push(match.tagIds);
    return `EXISTS (SELECT 1 FROM node_tags nt WHERE nt.node_id = ${alias}.id AND nt.tag_id = ANY($${params.length}::uuid[]))`;
  }
  if ("noteIds" in match) {
    params.push(match.noteIds);
    return `${alias}.id = ANY($${params.length}::uuid[])`;
  }
  if ("changedBy" in match) {
    params.push(match.changedBy);
    const who = `$${params.length}::text`;
    return match.when === "recent"
      ? `EXISTS (SELECT 1 FROM node_event_meta m WHERE m.node_id = ${alias}.id::text
           AND m.last_event_at > now() - interval '30 days' AND lower(m.actor_id) = lower(${who}))`
      : `COALESCE((SELECT m.actor_id FROM node_event_meta m WHERE m.node_id = ${alias}.id::text
           ORDER BY m.last_event_at DESC, m.actor_id LIMIT 1), '') = ${who}`;
  }
  params.push(match.changedSince);
  return `COALESCE(${match.published ? PUBLISHED_CHANGED_AT_SQL : CHANGED_AT_SQL} >= $${params.length}::timestamptz, FALSE)`;
}

/**
 * Append parameterised WHERE conditions for `filters` onto `where`/`params`,
 * against content_nodes aliased as `alias`. Mutates both arrays.
 */
export function appendFilterClauses(
  filters: ResolvedMatch[],
  where: string[],
  params: unknown[],
  alias: string,
): void {
  for (const f of filters) {
    if (!("field" in f)) {
      where.push(matchNodeSql(f, params, alias));
      continue;
    }
    // "Manual order" (sort_order, the name saved views keep) is the order key now, compared as text by byte.
    const key = f.field === "sort_order" && !f.property ? "order_key" : f.field;
    if (!f.property && BUILT_IN_FIELDS.has(f.field)) {
      const typed = TYPED_BUILT_INS[key];
      if (typed && TYPED_OPS.has(f.op) && !typed.accepts(f.value ?? "")) {
        // A value the column's type cannot take (a date still being typed in
        // the view builder, which autosaves; an onden-query block): equal to
        // or ordered against nothing, so ne keeps every row and the rest keep
        // none — never a failed cast.
        where.push(f.op === "ne" ? "TRUE" : "FALSE");
        continue;
      }
      if (typed && isDayComparison(f)) {
        where.push(builtInDaySql(`${alias}.${sqlIdentifier(key)}`, f.op, f.value!, params));
        continue;
      }
      switch (f.op) {
        case "eq":
          params.push(f.value ?? "");
          where.push(typed ? `${alias}.${sqlIdentifier(key)} = $${params.length}::${typed.cast}` : `${alias}.${sqlIdentifier(key)} = $${params.length}`);
          break;
        case "ne":
          params.push(f.value ?? "");
          where.push(typed ? `${alias}.${sqlIdentifier(key)} <> $${params.length}::${typed.cast}` : `${alias}.${sqlIdentifier(key)} <> $${params.length}`);
          break;
        case "contains":
          params.push(containsPattern(f.value ?? ""));
          // Never the bare column: PGroonga's index on the title would answer ILIKE too, and it misses one or two characters
          // inside a word ("100%" for "0"), so which notes a view lists would hang on the plan (services/textSearch.ts).
          where.push(`coalesce(${alias}.${sqlIdentifier(key)}::text, '') ILIKE $${params.length}`);
          break;
        case "empty":
          where.push(`(${alias}.${sqlIdentifier(key)} IS NULL OR ${alias}.${sqlIdentifier(key)}::text = '')`);
          break;
        case "nempty":
          where.push(`(${alias}.${sqlIdentifier(key)} IS NOT NULL AND ${alias}.${sqlIdentifier(key)}::text <> '')`);
          break;
        case "gt":
        case "gte":
        case "lt":
        case "lte": {
          // Already-typed columns (dates/sort_order) cast the param to the
          // column type; text columns (title/slug) compare lexicographically.
          params.push(f.value ?? "");
          where.push(
            typed
              ? `${alias}.${sqlIdentifier(key)} ${RANGE_OPS[f.op]} $${params.length}::${typed.cast}`
              : `${alias}.${sqlIdentifier(key)} ${RANGE_OPS[f.op]} $${params.length}`,
          );
          break;
        }
      }
      continue;
    }
    // Attribute filter via correlated EXISTS.
    params.push(key);
    const keyIdx = params.length;
    // eq/ne against a bare date: the value as written, or a date on that workspace day.
    const sameDay = (p: string) => isDayComparison(f) ? ` OR ${dayValueSql("na")} = (${p}::text)::date` : "";
    switch (f.op) {
      case "eq":
        params.push(f.value ?? "");
        where.push(`EXISTS (SELECT 1 FROM node_attributes na
          WHERE na.node_id = ${alias}.id AND na.key = $${keyIdx}
            AND (${equalsValueSql(`$${params.length}`)}${sameDay(`$${params.length}`)}))`);
        break;
      case "ne":
        // ne = no row OR a row with a different value (missing ≠ the value);
        // a list differs when none of its elements is the value.
        params.push(f.value ?? "");
        where.push(`NOT EXISTS (SELECT 1 FROM node_attributes na
          WHERE na.node_id = ${alias}.id AND na.key = $${keyIdx}
            AND (${equalsValueSql(`$${params.length}`)}${sameDay(`$${params.length}`)}))`);
        break;
      case "contains":
        params.push(containsPattern(f.value ?? ""));
        where.push(`EXISTS (SELECT 1 FROM node_attributes na
          WHERE na.node_id = ${alias}.id AND na.key = $${keyIdx}
            AND na.value ILIKE $${params.length})`);
        break;
      case "empty":
        where.push(`NOT EXISTS (SELECT 1 FROM node_attributes na
          WHERE na.node_id = ${alias}.id AND na.key = $${keyIdx}
            AND na.value <> '')`);
        break;
      case "nempty":
        where.push(`EXISTS (SELECT 1 FROM node_attributes na
          WHERE na.node_id = ${alias}.id AND na.key = $${keyIdx}
            AND na.value <> '')`);
        break;
      case "gt":
      case "gte":
      case "lt":
      case "lte": {
        // Typed range comparison. The arm is chosen by the COMPARISON VALUE's
        // format at build time (it's known here in JS) — NOT by OR-ing a numeric
        // and a timestamptz arm in SQL. The OR form is unsafe: Postgres binds
        // one type to the placeholder and constant-folds the value cast in BOTH
        // arms regardless of which row-side guard is reachable, so `'2020'` gets
        // cast to timestamptz (or a date string to numeric) and 500s EVERY range
        // query. Emitting only the matching arm casts the value exactly once.
        // The row side reads through numericValueSql / dateValueSql, so a
        // mistyped stored value can't 500 the cast either. A range value that
        // is no number or calendar date (isCalendarDate, as compareAttribute
        // reads it) matches nothing (FALSE) — same as missing-attribute-excludes-row.
        const cmp = RANGE_OPS[f.op];
        const rangeVal = f.value ?? "";
        if (NUMBER_RE.test(rangeVal)) {
          params.push(rangeVal);
          const valIdx = params.length;
          where.push(`EXISTS (SELECT 1 FROM node_attributes na
            WHERE na.node_id = ${alias}.id AND na.key = $${keyIdx}
              AND ${numericValueSql("na")} ${cmp} ($${valIdx}::text)::numeric)`);
        } else if (isDayComparison(f)) {
          // A bare date: compared as workspace days (2026-11-14T10:00 is lte 2026-11-14).
          params.push(rangeVal);
          where.push(`EXISTS (SELECT 1 FROM node_attributes na
            WHERE na.node_id = ${alias}.id AND na.key = $${keyIdx}
              AND ${dayValueSql("na")} ${cmp} ($${params.length}::text)::date)`);
        } else if (isCalendarDate(rangeVal)) {
          params.push(rangeVal);
          const valIdx = params.length;
          where.push(`EXISTS (SELECT 1 FROM node_attributes na
            WHERE na.node_id = ${alias}.id AND na.key = $${keyIdx}
              AND ${dateValueSql("na")} ${cmp} ($${valIdx}::text)::timestamptz)`);
        } else {
          // No arm reads the key: take its param back, or the statement gets
          // one more param than it uses and Postgres refuses it (a 500).
          params.pop();
          where.push(`FALSE`);
        }
        break;
      }
    }
  }
}
