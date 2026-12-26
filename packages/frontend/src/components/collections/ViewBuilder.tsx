// collection-field-authoring — in-UI filter / sort / group-by builder.
//
// CollectionView (f66b999) can RENDER saved views, but until now they were
// only ever created table-only with hardcoded visible_fields; the filters,
// sorts and group_by that make a database view useful were API/YAML-only.
// This builder closes that gap entirely in the UI: it edits the SAME view
// config the backend already persists (collection_views.filters / sorts /
// group_by / visible_fields), through the existing
//   PATCH /api/tags/:tagId/views/:viewId (a note's: /api/nodes/:id/views/:viewId)
// route — no new endpoint, no new column. The operator set mirrors the
// backend's services/filter/sqlClauses.ts (the trust boundary), so anything
// the builder offers, the executor actually runs.
//
// Field choices = the supertag's schema field keys + the built-in columns the
// executor whitelists for sort (title / updated_at / created_at / sort_order).

import { type FilterOpName } from "@onden/markdown";
import { BUILT_IN_SORT_FIELDS, canonicalJson } from "@onden/markdown/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { SAVE_DEBOUNCE_MS } from "../../lib/persistScheduler";
import { onPageHide } from "../../lib/pageHide";
import { fieldDisplayName } from "../viewLayoutKit";
import { Plus, Trash2, Filter, ArrowUpDown, Rows3 } from "lucide-react";
import { createAutosave, useStillWaiting, viewSavePath, viewWriter, writeErrors, type ViewOwner } from "../../lib/data";
import type { SavedView } from "./CollectionView";
import { useT } from "../../lib/i18n";
import EmptyState from "../EmptyState";
import { placementChanges } from "./layoutChoices";
import { Checkbox, Pressable, Select, TextField } from "../ui";

// The ops are @onden/markdown's FILTER_OP_NAMES, the list the server validates
// against (a value-bearing op needs a value input; empty/nempty don't).
const FILTER_OPS: { value: FilterOp; label: string; needsValue: boolean }[] = [
  { value: "eq", label: "is", needsValue: true },
  { value: "ne", label: "is not", needsValue: true },
  { value: "contains", label: "contains", needsValue: true },
  { value: "empty", label: "is empty", needsValue: false },
  { value: "nempty", label: "is not empty", needsValue: false },
  { value: "gt", label: "is greater than", needsValue: true },
  { value: "gte", label: "is at least", needsValue: true },
  { value: "lt", label: "is less than", needsValue: true },
  { value: "lte", label: "is at most", needsValue: true },
];
type FilterOp = FilterOpName;
interface FilterClause { field: string; op: FilterOp; value?: string }
interface SortClause { field: string; dir: "asc" | "desc" }

// Built-in columns the server whitelists for sort (BUILT_IN_SORT_FIELDS) are
// also the always-available identity columns for filtering.
const BUILT_IN_SORTS: readonly string[] = BUILT_IN_SORT_FIELDS;

type ViewChanges = { filters?: FilterClause[]; sorts?: SortClause[]; group_by?: string | null; layout_config?: Record<string, unknown>; visible_fields?: string[] };

type Props = {
  /** The tag or note the view belongs to. */
  owner: ViewOwner;
  view: SavedView;
  /** Schema field keys for this supertag — the attribute fields the user can
   *  filter / sort / group by, on top of the built-ins. */
  fieldKeys: string[];
  /** Called after a successful persist so the host can re-exec the query. */
  onSaved: () => void;
  /** The name an automatic view name becomes with these changes; null keeps it. */
  nameAfter?: (changes: ViewChanges) => string | null;
};

export default function ViewBuilder({ owner, view, fieldKeys, onSaved, nameAfter }: Props) {
  const t = useT();
  const fieldLabel = (k: string) => fieldDisplayName(k, t);
  // Local working copy — edits are debounced into one PATCH so dragging a
  // value input doesn't fire a request per keystroke.
  const [filters, setFilters] = useState<FilterClause[]>(() => (view.filters as FilterClause[]) ?? []);
  const [sorts, setSorts] = useState<SortClause[]>(() => (view.sorts as SortClause[]) ?? []);
  const [groupBy, setGroupBy] = useState<string | null>(view.group_by ?? null);
  const [totals, setTotals] = useState(view.layout_config?.aggregates === true);
  // The shared autosave (lib/data/autosave): one save of a view at a time, the newest draft after it, and a status per
  // view. Edits within one window go out together (a filter removal followed by a sort change inside it used to send
  // only the sorts and lose the filter change, GAP-123).
  const [reports, setReports] = useState(0);
  const [autosave] = useState(() => createAutosave(() => setReports((n) => n + 1)));
  const status = autosave.statusOf(view.id);
  const waiting = useStillWaiting(viewSavePath(owner, view.id));
  // Everything edited in each view since it was last quiet, sent or not: what the controls show over its stored row.
  const edits = useRef(new Map<string, ViewChanges>());
  // Every value each view's saves sent since it was last quiet, per field (canonicalJson: jsonb gives the keys back in its own order): a row that comes back holding one
  // of them answers one of these saves, not a change made elsewhere.
  const sent = useRef(new Map<string, Map<string, Set<string>>>());
  const quiet = (viewId: string) => { edits.current.delete(viewId); sent.current.delete(viewId); };
  const nameAfterRef = useRef(nameAfter);
  nameAfterRef.current = nameAfter;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  // Re-seed when the active view changes (chip switch) — otherwise the builder keeps showing the previous
  // view's clauses. The same view's row coming back (the answer of a save, a sync) never replaces a draft that
  // has edits not sent yet, a save in flight, or a refusal the person has not fixed (asked of THIS view: another
  // view's edits do not hold it back): letters typed during a round trip would vanish. The row that had to wait is
  // shown the moment the draft is quiet, except where it holds what one of this builder's own saves sent: that is the
  // answer to an older save (its reload can come while a newer save is in flight), and the newest edit stands there.
  const seeded = useRef(view.id);
  const skipped = useRef<SavedView | null>(null);
  const seed = (from: SavedView) => {
    skipped.current = null;
    setFilters((from.filters as FilterClause[]) ?? []);
    setSorts((from.sorts as SortClause[]) ?? []);
    setGroupBy(from.group_by ?? null);
    setTotals(from.layout_config?.aggregates === true);
  };
  useEffect(() => {
    if (!autosave.isOpen(view.id)) { quiet(view.id); seed(view); }
    else {
      // Still open: keep the controls while on this view; coming back to it, show its edits over the stored row.
      if (seeded.current !== view.id) seed({ ...view, ...edits.current.get(view.id) } as SavedView);
      skipped.current = view;
    }
    seeded.current = view.id;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed only sets state
  }, [view.id, view.filters, view.sorts, view.group_by, view.layout_config]);
  useEffect(() => {
    const waiting = skipped.current;
    if (waiting && waiting.id === view.id && !autosave.isOpen(view.id)) {
      const mine = sent.current.get(view.id);
      const shown = { ...waiting };
      for (const [field, value] of Object.entries(edits.current.get(view.id) ?? {})) {
        if (mine?.get(field)?.has(canonicalJson(shown[field as keyof SavedView]))) Object.assign(shown, { [field]: value });
      }
      quiet(view.id);
      seed(shown);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on every autosave report; the skipped row is a ref
  }, [reports]);

  const persist = useCallback((patch: ViewChanges) => {
    const viewId = view.id;
    if (!autosave.isOpen(viewId)) quiet(viewId);
    edits.current.set(viewId, { ...edits.current.get(viewId), ...patch });
    // The automatic name is computed here, with the view it belongs to, not when the save is sent with whatever view is
    // active by then.
    autosave.amend<ViewChanges & { name?: string }>(viewId, (waiting) => {
      const { name: _renamed, ...changes } = { ...waiting, ...patch };
      const name = nameAfterRef.current?.(changes);
      return name ? { ...changes, name } : changes;
    }, async (changes) => {
      const fields = sent.current.get(viewId) ?? new Map<string, Set<string>>();
      sent.current.set(viewId, fields);
      for (const [field, value] of Object.entries(changes)) fields.set(field, (fields.get(field) ?? new Set()).add(canonicalJson(value)));
      // The view writer queues it offline / on a transient failure and replays it; a refusal is reported once by the writer.
      const result = await viewWriter.update(owner, viewId, changes);
      onSavedRef.current();
      return result;
    }, SAVE_DEBOUNCE_MS.view);
  }, [view.id, owner, autosave]);

  // Leaving the builder (closing the panel) or the page (closed, hidden) sends what is pending instead of
  // dropping it with the timer.
  useEffect(() => {
    const stop = onPageHide(() => { void autosave.flush(true); });
    return () => { stop(); void autosave.flush(true); };
  }, [autosave]);

  // ── Filters ──────────────────────────────────────────────────────────────
  const allFilterFields = [...BUILT_IN_SORTS.filter((f) => f !== "sort_order"), ...fieldKeys];
  const addFilter = () => {
    const next = [...filters, { field: allFilterFields[0] ?? "title", op: "contains" as FilterOp, value: "" }];
    setFilters(next);
    persist({ filters: next });
  };
  const patchFilter = (i: number, p: Partial<FilterClause>) => {
    const next = filters.map((f, idx) => (idx === i ? { ...f, ...p } : f));
    setFilters(next);
    persist({ filters: next });
  };
  const removeFilter = (i: number) => {
    const next = filters.filter((_, idx) => idx !== i);
    setFilters(next);
    persist({ filters: next });
  };

  // ── Sorts ────────────────────────────────────────────────────────────────
  const allSortFields = [...BUILT_IN_SORTS, ...fieldKeys];
  const addSort = () => {
    const next = [...sorts, { field: allSortFields[0] ?? "title", dir: "asc" as const }];
    setSorts(next);
    persist({ sorts: next });
  };
  const patchSort = (i: number, p: Partial<SortClause>) => {
    const next = sorts.map((s, idx) => (idx === i ? { ...s, ...p } : s));
    setSorts(next);
    persist({ sorts: next });
  };
  const removeSort = (i: number) => {
    const next = sorts.filter((_, idx) => idx !== i);
    setSorts(next);
    persist({ sorts: next });
  };

  // ── Group-by ───────────────────────────────────────────────────────────────
  const setGroup = (field: string | null) => {
    setGroupBy(field);
    persist(placementChanges({ key: "group_by" }, field ?? "", view));
  };

  // The totals row is a table feature (layout_config.aggregates); the rest of
  // layout_config rides along because the view PATCH replaces it whole.
  const setShowTotals = (on: boolean) => {
    setTotals(on);
    persist({ layout_config: { ...view.layout_config, aggregates: on } });
  };

  return (
    <div className="cv-builder">
      <div className="cv-builder-status" aria-live="polite">
        {status === "saving" || status === "unsaved" ? t("Saving…") : status === "queued" && waiting ? writeErrors.queuedMessage() : status === "error" ? t("Save failed") : ""}
      </div>

      {/* Filters */}
      <div className="cv-builder-group">
        <div className="cv-builder-head">
          <Filter size={12} /> <span>{t("Filter")}</span>
        </div>
        {filters.length === 0 && <EmptyState size="inline" as="span" title={t("No filters — showing every #note.")} />}
        {filters.map((f, i) => {
          const op = FILTER_OPS.find((o) => o.value === f.op) ?? FILTER_OPS[0];
          return (
            <div key={i} className="cv-builder-row">
              <Select className="cv-builder-input" value={f.field} onChange={(e) => patchFilter(i, { field: e.target.value })}>
                {allFilterFields.map((k) => <option key={k} value={k}>{fieldLabel(k)}</option>)}
              </Select>
              <Select className="cv-builder-input cv-builder-op" value={f.op} onChange={(e) => patchFilter(i, { op: e.target.value as FilterOp })}>
                {FILTER_OPS.map((o) => <option key={o.value} value={o.value}>{t(o.label)}</option>)}
              </Select>
              {op.needsValue && (
                <TextField
                  className="cv-builder-input"
                  placeholder={t("value")}
                  value={f.value ?? ""}
                  onChange={(e) => patchFilter(i, { value: e.target.value })}
                />
              )}
              <Pressable className="cv-builder-del" onClick={() => removeFilter(i)} title={t("Remove filter")} aria-label={t("Remove filter")}>
                <Trash2 size={12} />
              </Pressable>
            </div>
          );
        })}
        <Pressable className="cv-builder-add" onClick={addFilter}><Plus size={12} /> {t("Add filter")}</Pressable>
      </div>

      {/* Sorts */}
      <div className="cv-builder-group">
        <div className="cv-builder-head">
          <ArrowUpDown size={12} /> <span>{t("Sort")}</span>
        </div>
        {sorts.length === 0 && <EmptyState size="inline" as="span" title={t("Default order.")} />}
        {sorts.map((s, i) => (
          <div key={i} className="cv-builder-row">
            <Select className="cv-builder-input" value={s.field} onChange={(e) => patchSort(i, { field: e.target.value })}>
              {allSortFields.map((k) => <option key={k} value={k}>{fieldLabel(k)}</option>)}
            </Select>
            <Select className="cv-builder-input cv-builder-op" value={s.dir} onChange={(e) => patchSort(i, { dir: e.target.value as "asc" | "desc" })}>
              <option value="asc">{t("ascending")}</option>
              <option value="desc">{t("descending")}</option>
            </Select>
            <Pressable className="cv-builder-del" onClick={() => removeSort(i)} title={t("Remove sort")} aria-label={t("Remove sort")}>
              <Trash2 size={12} />
            </Pressable>
          </div>
        ))}
        <Pressable className="cv-builder-add" onClick={addSort}><Plus size={12} /> {t("Add sort")}</Pressable>
      </div>

      {/* Group-by */}
      <div className="cv-builder-group">
        <div className="cv-builder-head">
          <Rows3 size={12} /> <span>{t("Group by")}</span>
        </div>
        <Select
          className="cv-builder-input"
          value={groupBy ?? ""}
          onChange={(e) => setGroup(e.target.value || null)}
        >
          <option value="">{t("— none —")}</option>
          {[...BUILT_IN_SORTS.filter((f) => f !== "sort_order" && f !== "updated_at" && f !== "created_at"), ...fieldKeys].map((k) => (
            <option key={k} value={k}>{fieldLabel(k)}</option>
          ))}
        </Select>
      </div>

      {view.layout === "table" && (
        <div className="cv-builder-group">
          <label className="cv-builder-check">
            <Checkbox checked={totals} onChange={(e) => setShowTotals(e.target.checked)} />
            <span>{t("Show totals row")}</span>
          </label>
          <EmptyState size="inline" as="span" title={t("Adds the row count, and the sum and average of number columns, under the table.")} />
        </div>
      )}
    </div>
  );
}
