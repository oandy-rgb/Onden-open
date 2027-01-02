// What a Markdown export leaves out on purpose, said in plain words in one
// text file inside the archive (nothing is written when nothing was left out).
// A vault of .md files cannot carry the trash, where cards sit on a whiteboard
// and how they are connected, a tag's fields and colour, or the note data that
// exportFates.ts marks as listed (a drawing travels as pictures: exportInk.ts);
// the full backup (services/backupArchive.ts) carries them.

import { TASK_ATTR } from "@onden/markdown";
import { pool } from "../db.js";
import type { ActorCtx } from "../types.js";
import type { ArchiveSink } from "./archiveStream.js";
import { readableScopeSql } from "./readPolicy.js";
import { reviewSeam } from "./reviewSeam.js";
import { spaceScopeSql } from "../spine/spaceScope.js";
import { whiteboardNoteSql, whiteboardShownSql } from "./boardStore.js";
import { isTaskSql, presentNoteIdSql, taskHostLiveSql, TWIN_OF_KEY } from "../spine/taskIdentity.js";
import { keysListedAs, type LeftOutKind } from "./exportFates.js";
import type { TaskListLang } from "./taskListFile.js";
import { liveNodeSql, liveTagNodeSql } from "../spine/nodeSql.js";

/** The counts that only reading each note's data gives (exportZip.ts writeVault). */
export type NotesLeftOut = Record<Exclude<LeftOutKind, "canvases" | "taskDates">, number>;

export type LeftOut = NotesLeftOut & { /** Notes where this person has review progress, on the note or a paragraph of it. */ review: number; trashed: number; canvases: number; taskDates: number; tagsWithSettings: number; /** Attachments the notes link to that are not in the archive (not readable, or the file is gone). */ attachments: number };

export const LEFT_OUT_FILE: Record<TaskListLang, string> = { "zh-TW": "未匯出的內容.txt", en: "left-out.txt" };

/** How many notes in the trash, whiteboards (a note's whiteboard tab) and tags with fields or a colour
 *  `actor` can read that the Markdown export does not carry. */
export async function readLeftOut(
  actor: ActorCtx | null, workspaceId: string, attachments: number, notes: NotesLeftOut,
): Promise<LeftOut> {
  const params: unknown[] = [workspaceId, keysListedAs("taskDates"), TWIN_OF_KEY, TASK_ATTR.times];
  const live = readableScopeSql(actor, "cn", params);
  const retained = spaceScopeSql(actor, "cn", params);
  const review = actor ? await reviewSeam()?.reviewedNotes(workspaceId, actor) ?? 0 : 0;
  const { rows } = await pool.query<{ trashed: string; canvases: string; tags: string; dated: string }>(
    `SELECT count(*) FILTER (WHERE cn.node_type = 'content' AND cn.hidden = false
                              AND (cn.deleted_at IS NOT NULL OR NOT ${taskHostLiveSql("cn")}) AND ${retained}
                              AND NOT (${live})) AS trashed,
            count(*) FILTER (WHERE cn.node_type IN ('content', 'canvas') AND ${liveNodeSql("cn")} AND ${live}
                              AND ${whiteboardNoteSql("cn")} AND ${whiteboardShownSql("cn")}) AS canvases,
            count(*) FILTER (WHERE ${liveTagNodeSql("cn")} AND ${live}
                              AND (cn.tag_color IS NOT NULL
                                   OR (jsonb_typeof(cn.tag_schema->'fields') = 'array' AND jsonb_array_length(cn.tag_schema->'fields') > 0)
                                   OR COALESCE(cn.tag_schema->>'description', '') <> '')) AS tags,
            -- Tasks written as lines of a note: the line keeps its box, not these fields. A task planned more than once: the
            -- task list file carries one of its times.
            count(*) FILTER (WHERE cn.hidden AND ${liveNodeSql("cn")} AND ${live} AND ${isTaskSql("cn")}
                              AND (${presentNoteIdSql("cn.parent_id")} IS NOT NULL
                                OR EXISTS (SELECT 1 FROM node_attributes m WHERE m.node_id = cn.id AND m.key = $4))
                              AND EXISTS (SELECT 1 FROM node_attributes d WHERE d.node_id = cn.id AND d.key = ANY($2::text[]))
                              AND NOT EXISTS (SELECT 1 FROM node_attributes t WHERE t.node_id = cn.id AND t.key = $3)) AS dated
       FROM content_nodes cn WHERE cn.workspace_id = $1`,
    params,
  );
  const row = rows[0]!;
  return { ...notes, trashed: Number(row.trashed), canvases: Number(row.canvases), tagsWithSettings: Number(row.tags), taskDates: Number(row.dated), review, attachments };
}

const WORDS: Record<TaskListLang, { title: string; hint: string } & Record<keyof LeftOut, (n: number) => string>> = {
  "zh-TW": {
    title: "這份匯出沒有包含下列內容：",
    trashed: (n) => `垃圾桶裡的筆記：${n} 篇`,
    canvases: (n) => `白板上的卡片位置與連線：${n} 張白板`,
    taskDates: (n) => `筆記內任務的日期、時間、提醒與重複（以及排了好幾段時間的任務）：${n} 個任務`,
    highlights: (n) => `PDF 上的文字或區塊劃線：${n} 篇`,
    marks: (n) => `釘選與顏色：${n} 篇`,
    schedule: (n) => `每週上課時段：${n} 篇`,
    review: (n) => `複習進度：${n} 篇`,
    tagsWithSettings: (n) => `標籤的欄位、說明與顏色：${n} 個標籤`,
    attachments: (n) => `沒有附上的附件（讀不到或檔案已不在）：${n} 個，筆記裡的連結維持原本的位址`,
    hint: "想把這些一起帶走，請改用「完整備份」。",
  },
  en: {
    title: "This export does not include:",
    trashed: (n) => `Notes in the trash: ${n}`,
    canvases: (n) => `Card positions and connections on whiteboards: ${n} whiteboard${n === 1 ? "" : "s"}`,
    taskDates: (n) => `Dates, times, reminders and repeats of tasks written in notes (and of tasks planned more than once): ${n} task${n === 1 ? "" : "s"}`,
    highlights: (n) => `Text and area highlights on PDFs: ${n} note${n === 1 ? "" : "s"}`,
    marks: (n) => `Pins and note colours: ${n} note${n === 1 ? "" : "s"}`,
    schedule: (n) => `Weekly class times: ${n} note${n === 1 ? "" : "s"}`,
    review: (n) => `Review progress: ${n} note${n === 1 ? "" : "s"}`,
    tagsWithSettings: (n) => `Tag fields, descriptions and colours: ${n} tag${n === 1 ? "" : "s"}`,
    attachments: (n) => `Attachments not included (not readable, or the file is gone): ${n}; their links keep the original address`,
    hint: "To take these along, use the full backup instead.",
  },
};

/** The report's lines, in the order they are written. */
const ORDER: ReadonlyArray<keyof LeftOut> = ["trashed", "canvases", "tagsWithSettings", "taskDates", "highlights", "marks", "schedule", "review", "attachments"];

/** The report's text, or null when nothing was left out. */
export function leftOutText(left: LeftOut, lang: TaskListLang): string | null {
  const words = WORDS[lang];
  const lines = ORDER.flatMap((kind) => (left[kind] > 0 ? [words[kind](left[kind])] : []));
  return lines.length === 0 ? null : `${words.title}\n${lines.map((line) => `- ${line}`).join("\n")}\n\n${words.hint}\n`;
}

export async function writeLeftOutReport(out: ArchiveSink, actor: ActorCtx | null, workspaceId: string, lang: TaskListLang, attachments: number, notes: NotesLeftOut): Promise<void> {
  const text = leftOutText(await readLeftOut(actor, workspaceId, attachments, notes), lang);
  if (text !== null) await out.addText(LEFT_OUT_FILE[lang], text);
}
