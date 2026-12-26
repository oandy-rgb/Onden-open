import { useCallback, useEffect, useRef, useState } from "react";
import { SAVE_DEBOUNCE_MS } from "../../../lib/persistScheduler";
import { onPageHide } from "../../../lib/pageHide";
import type { Tag } from "../../../lib/api";
import { createAutosave, tagSchemaPath, useStillWaiting, namedFields, tagSchemaWriter } from "../../../lib/data";
import type { TagModuleBehaviour } from "../../../lib/tagModules";
import type { Behaviour, FieldDef } from "../../TagsPanel";

type SchemaPatch = Partial<{ fields: FieldDef[]; behaviour: Behaviour }>;

/** The tag's editable schema (fields, behaviour) and its saving status.
 *
 *  `save(patch)` shows the edit at once and submits it after a 600ms pause (or 5 s after the first unsent edit, SAVE_MAX_WAIT_MS, when typing never pauses);
 *  edits across sections within one window MERGE into one PATCH. `flush()`
 *  submits what is waiting now (also when the page unmounts). `status` is
 *  "queued" when the schema writer holds the edit for later (offline or a
 *  transient failure) and "error" when it was refused. `tag` is the live
 *  catalog row; the draft follows it while it has no edits of its own. */
export function useSchemaDraft({ tag, onSaved }: { tag: Tag; onSaved?: () => void }) {
  const [fields, setFields] = useState<FieldDef[]>(tag.schema_fields ?? []);
  // The catalog row (data.tags, also kept offline) already carries the fields and
  // behaviour from /api/tags; start from it so the page is whole offline.
  const [behaviour, setBehaviour] = useState<(Behaviour & TagModuleBehaviour) | null>((tag.schema_behaviour as (Behaviour & TagModuleBehaviour) | null | undefined) ?? null);
  // One PATCH of the tag at a time, carrying every slice edited since the last (lib/data/autosave): a single timer with
  // per-call payloads would drop the earlier section's change (UI shows it, reload loses it).
  const [, setReports] = useState(0);
  const [autosave] = useState(() => createAutosave(() => setReports((n) => n + 1)));
  const saving = autosave.statusOf(tag.id);
  const waiting = useStillWaiting(tagSchemaPath(tag.id));
  const status = (saving === "queued" && waiting) || saving === "error" ? saving : saving === "saving" || saving === "unsaved" ? "saving" as const : "saved" as const;
  const statusRef = useRef(status);
  statusRef.current = status;
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const behaviourRef = useRef(behaviour);
  behaviourRef.current = behaviour;
  // The catalog row (data.tags: kept current by sync, also offline) is the one source of the saved
  // settings, and tagSchemaWriter writes every save into it at once. So a change that is not ours
  // (another device, a reconnect) arrives as a different row, and is shown unless this editor still has
  // edits of its own: typed and waiting, in flight, queued, or refused and kept for the person to fix.
  // There is no read of its own that a late, older answer could win.
  const stored = tag.schema_fields;
  const storedBehaviour = tag.schema_behaviour;
  useEffect(() => {
    if (statusRef.current !== "saved") return;
    if (JSON.stringify(namedFields(fieldsRef.current)) === JSON.stringify(stored ?? [])) return;
    setFields((stored ?? []) as FieldDef[]);
  }, [stored]);
  useEffect(() => {
    if (statusRef.current !== "saved") return;
    if (JSON.stringify(behaviourRef.current ?? {}) === JSON.stringify(storedBehaviour ?? {})) return;
    setBehaviour((storedBehaviour ?? {}) as Behaviour & TagModuleBehaviour);
  }, [storedBehaviour]);

  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const flush = useCallback(async () => { await autosave.flush(); }, [autosave]);
  useEffect(() => {
    // Hiding the page or leaving the tag submits the draft too, without waiting for a save in flight: a closed tab
    // would drop it. The shared queue owns retries.
    const leave = () => { void autosave.flush(true); };
    const stop = onPageHide(leave);
    return () => { stop(); leave(); };
  }, [autosave]);
  const save = useCallback((patch: SchemaPatch) => {
    const tagId = tag.id;
    autosave.amend<SchemaPatch>(tagId, (waiting) => ({ ...waiting, ...patch }), async (body) => {
      // The tag-schema writer queues it offline / on a transient failure and
      // replays it; a refusal is reported once (a toast, not only the status
      // label — GAP-144). Editing a tag's schema is a queued CONFIG
      // edit — the server applies it when the write drains.
      const result = await tagSchemaWriter.update(tagId, body);
      if (result.status === "accepted") onSavedRef.current?.(); // refresh only when actually applied
      return result;
    }, SAVE_DEBOUNCE_MS.schema);
  }, [tag.id, autosave]);

  return { fields, setFields, behaviour, setBehaviour, status, save, flush };
}
