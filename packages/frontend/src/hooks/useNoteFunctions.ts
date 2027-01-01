import { useEffect, useMemo, useState } from "react";
import type { ContentNode } from "../lib/api";
import { drafts, noteActionsFor, useShownStatus, useTasksRead, type ReadStatus } from "../lib/data";
import { useOnline, useTagRows, useAllNodes, useCanvasMemberships, useEdges } from "../lib/appStore";
import { useCapabilities } from "../lib/capabilities";
import { t } from "../lib/i18n";
import { pendingItems } from "../lib/aiSuggestions";
import { MODULES, importedModules, loadNoteFunctionFiles, noteCommandsOf, noteFunctionFiles, type AiSuggestionsSummary, type NoteCommand, type NoteFunctionEnv, type NoteFunctionNav, type NoteFunctionRow } from "../modules";
import { useAiSuggestions } from "./useAiSuggestions";
import { useAiEnabled, useModuleFilter } from "./useModuleFilter";
import { isNote } from "@onden/markdown/contract";

const NONE: NoteFunctionRow[] = [];

/** What the panel shows: its rows, and how far to trust the task list they were built from (said once for the panel,
 *  not on each row). */
type NoteFunctions = { rows: NoteFunctionRow[]; tasksStatus: ReadStatus };

/** A note command with a `row`. Its module's name is used unless the row names itself. */
function commandRow(command: NoteCommand, moduleId: string, env: NoteFunctionEnv, run?: (command: NoteCommand) => void): NoteFunctionRow[] {
  const { row } = command;
  if (!row) return [];
  const related = row.related ? row.related(env.node, env.body) : true;
  const name = row.name ?? MODULES.find((m) => m.id === moduleId)?.library.title ?? "";
  // A row with no tie yet says what the function would do, not how the note stands.
  const status = related ? row.describe(env.node, env.body) : t(row.hint ?? command.label);
  return [{
    id: command.id,
    Icon: row.Icon,
    name: t(name),
    related,
    status,
    line: related && row.fact ? [status, t(".")] : undefined,
    action: run && { label: t(row.action), run: () => run(command) },
  }];
}

/** The files behind the rows (modules/noteFunctionFiles). Until they are here there are no rows. */
function useNoteFunctionFiles() {
  const [files, setFiles] = useState(noteFunctionFiles);
  useEffect(() => {
    if (!files) void loadNoteFunctionFiles().then(setFiles);
  }, [files]);
  return files;
}

/** The open note as the rows read it. The body is the open draft when there is one (read, not subscribed: a keystroke
 *  must not re-render the panel; the next save or selection change refreshes it). */
function useOpenNote(node: ContentNode | null) {
  const online = useOnline();
  const caps = useCapabilities(online);
  return {
    online, isOwner: caps.isOwner, canEdit: !!node && caps.canEdit(node),
    body: node ? drafts.read(node.id)?.markdown ?? node.markdown ?? "" : "",
  };
}

/** The rows of the imported modules' `noteFunctionRows` and of their note commands that have a `row`, for a note the
 *  person may edit (a viewer gets the rows that only read). Empty for no note. The task list is `useTasksRead`'s value:
 *  it can include a task this device just added and the server has not confirmed. Its status rides beside the rows; a
 *  save still unconfirmed is not mentioned until it has waited `SLOW_UNCONFIRMED_MS`. */
function useFunctionRows(node: ContentNode | null, nav: NoteFunctionNav, suggestions: AiSuggestionsSummary | null, run?: (command: NoteCommand) => void): NoteFunctions {
  const isImported = useModuleFilter();
  const { online, isOwner, canEdit, body } = useOpenNote(node);
  const nodes = useAllNodes();
  const edges = useEdges();
  const tasksRead = useTasksRead({ noteId: node?.id ?? null });
  const tasks = tasksRead.value;
  const tasksLoading = tasksRead.status === "loading";
  const tasksUnreadable = tasksRead.status === "unreadable";
  const tasksStatus = useShownStatus(tasksRead);
  const tags = useTagRows();
  const memberships = useCanvasMemberships();
  const files = useNoteFunctionFiles();

  const rows = useMemo(() => {
    if (!node || !files) return NONE;
    const env: NoteFunctionEnv = {
      node, body, canEdit, online, nodes, edges, tasks, tasksLoading, tasksUnreadable, canvasMemberships: memberships ?? [], suggestions, nav,
    };
    const byModule = importedModules(isImported).map((m) => ({ id: m.id, rows: files.rowsOf.get(m.id)?.(env) ?? [] }));
    const commands = noteCommandsOf(isImported);
    // The commands the person can run on this note now (their `available`), for an editable note.
    const offered = canEdit
      ? noteActionsFor(node, { canEdit, isOwner, online, tags, body, commands: commands.map((c) => c.command) }).commands
      : [];
    const commandRows = offered.flatMap(({ command }) => {
      const entry = command && commands.find((c) => c.command === command);
      return entry ? commandRow(command, entry.moduleId, env, run) : [];
    });
    // The function catalog's functions the note lacks (components/functionCatalog/catalogRows); a module that already
    // has a row above is not listed twice.
    const withRows = new Set([
      ...byModule.filter((m) => m.rows.length).map((m) => m.id),
      ...offered.flatMap(({ command }) => commands.find((c) => c.command === command)?.moduleId ?? []),
    ]);
    const catalog = canEdit && isNote(node) ? files.catalogRows(node, tags ?? [], isImported, withRows) : NONE;
    return [...byModule.flatMap((m) => m.rows), ...commandRows, ...catalog];
  }, [node, files, body, canEdit, isOwner, online, nodes, edges, tasks, tasksLoading, tasksUnreadable, tags, memberships, suggestions, nav, run, isImported]);
  return useMemo(() => ({ rows, tasksStatus }), [rows, tasksStatus]);
}

/** What 「有關」 says of the open note (the rows' sentences). */
export function useNoteFunctions(node: ContentNode | null, nav: NoteFunctionNav): NoteFunctions {
  const { online, canEdit, body } = useOpenNote(node);
  const aiOn = useAiEnabled();
  const { view } = useAiSuggestions({ nodeId: node?.id, markdown: body, canEdit, online: online && aiOn });
  const summary = useMemo<AiSuggestionsSummary | null>(() => {
    const items = pendingItems(view);
    return node && items.length > 0 ? { pending: items.length, items } : null;
  }, [node, view]);
  return useFunctionRows(node, nav, summary);
}

/** What the note's ⋯ offers to do with it (the rows' actions). */
export function useNoteFunctionActions(node: ContentNode, nav: NoteFunctionNav, run: (command: NoteCommand) => void): Array<{ id: string; label: string; hint?: string; run: () => void }> {
  return useFunctionRows(node, nav, null, run).rows.flatMap(({ id, related, status, action }) =>
    action ? [{ id, label: action.label, hint: related ? undefined : status, run: () => void action.run() }] : []);
}
