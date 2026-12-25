// The notes a first open starts with, and the one switch that removes them.
//
// They are made through the app's own routes (POST /api/tags, POST /api/nodes), so they are ordinary notes in every
// way: events, history, search, links. Which rows are samples is remembered in a small table of the host
// (not a migration: it is the browser app's own bookkeeping, and a server never has it).

import { sql } from "kysely";
import { NODE_TYPE, localPlaceWords, type LocalPlace } from "@onden/markdown/contract";
import { db } from "../dbKysely.js";
import { liveNodeSql, tagNodeSql } from "../spine/nodeSql.js";
import { readAppState, writeAppState } from "./appState.js";

type Fetch = (request: Request) => Promise<Response>;
type SampleRows = { notes: string[]; tags: string[] };

const STATE_KEY = "sample-notes";

const readRows = () => readAppState<SampleRows>(STATE_KEY);

/** Whether the samples were ever made here (they stay "made" after being cleared, so they never come back). */
export async function sampleNotesState(): Promise<boolean> {
  return (await readRows()) !== undefined;
}

/** The welcome note (the first sample), or null when there are no samples. */
export async function welcomeNoteId(): Promise<string | null> {
  return (await readRows())?.notes[0] ?? null;
}

/** The ids of the sample notes still to clear (empty after clearing). */
export async function sampleNoteCount(): Promise<number> {
  return (await readRows())?.notes.length ?? 0;
}

/** How many live notes with some text the person has that are not samples: what a loss of this copy would actually cost them.
 *  No workspace condition: the browser app's database holds exactly one workspace. */
export async function personalNoteCount(): Promise<number> {
  const sampleIds = (await readRows())?.notes ?? [];
  const { rows } = await sql<{ n: number }>`SELECT count(*)::int AS n FROM content_nodes
    WHERE node_type = ${NODE_TYPE.content} AND ${sql.raw(liveNodeSql())} AND markdown ~ '\\S' AND NOT (id = ANY(${sampleIds}::uuid[]))`.execute(db);
  return rows[0]?.n ?? 0;
}

async function call<T>(fetchLocal: Fetch, origin: string, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetchLocal(new Request(new URL(path, origin).href, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  if (!response.ok) throw new Error(`${method} ${path} → ${response.status}`);
  return (await response.json().catch(() => ({}))) as T;
}

const newId = () => crypto.randomUUID();

/** The built-in tags every database starts with (migrations 012/015/020). A new trial has no use for them yet and an empty
 *  English tag list, in a Chinese-first first open, only confuses. They are hidden (a hidden tag is out of the lists and the
 *  graph but is not a deleted note, so 「最近刪除」 never shows something the person did not delete); a template or a starter
 *  pack that uses the tag still finds it. #admin-only can never be applied here (the trial has no administrator).
 *  Workspaces that already exist are not touched, except by `hideRetiredSeedTags` below. */
export const UNUSED_SEED_TAG_NAMES = ["admin-only", "archive", "book", "meeting", "person", "project"] as const;

const isUnusedSeedTag = (name: string) => (UNUSED_SEED_TAG_NAMES as readonly string[]).includes(name);

export async function retireUnusedSeedTags(fetchLocal: Fetch, origin: string): Promise<void> {
  const listed = await call<{ tags?: Array<{ id: string; name: string }> } | Array<{ id: string; name: string }>>(fetchLocal, origin, "GET", "/api/tags");
  const tags = Array.isArray(listed) ? listed : listed.tags ?? [];
  for (const tag of tags) {
    if (!isUnusedSeedTag(tag.name)) continue;
    await call(fetchLocal, origin, "PATCH", `/api/nodes/${tag.id}`, { hidden: true }).catch(() => undefined);
  }
}

const SEED_TAGS_HIDDEN_KEY = "seed-tags-hidden";

/** Which of `ids` are deleted tag definitions (「最近刪除」 lists every kind of note and does not say which). */
export async function deletedTagsAmong(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { rows } = await sql<{ id: string }>`SELECT id::text AS id FROM content_nodes
    WHERE ${sql.raw(tagNodeSql())} AND deleted_at IS NOT NULL AND id = ANY(${ids}::uuid[])`.execute(db);
  return new Set(rows.map((r) => r.id));
}

/** Copies opened before the seed tags were hidden instead of deleted have them in 「最近刪除」. Once per copy: bring each such
 *  tag back from the trash and hide it, so the trash holds only what the person deleted. Only tags: a plain note titled
 *  「book」 or 「meeting」 stays in the trash. A tag the person deleted on purpose and that carries one of these six names is
 *  brought back hidden too (hidden = out of every list, nothing lost), which is the harmless side of not being able to tell
 *  the two apart. When one fails the copy is not marked done, so the next open tries again. */
export async function hideRetiredSeedTags(fetchLocal: Fetch, origin: string, tagsAmong = deletedTagsAmong): Promise<number> {
  if ((await readAppState<boolean>(SEED_TAGS_HIDDEN_KEY)) === true) return 0;
  const page = await call<{ notes?: Array<{ id: string; title: string }> }>(fetchLocal, origin, "GET", "/api/history/deleted?days=365");
  const named = (page.notes ?? []).filter((note) => isUnusedSeedTag(note.title));
  const tags = await tagsAmong(named.map((note) => note.id));
  let changed = 0;
  let failed = false;
  for (const note of named) {
    if (!tags.has(note.id)) continue;
    try {
      await call(fetchLocal, origin, "POST", `/api/nodes/${note.id}/undelete`);
      await call(fetchLocal, origin, "PATCH", `/api/nodes/${note.id}`, { hidden: true });
      changed++;
    } catch {
      failed = true;
    }
  }
  if (!failed) await writeAppState(SEED_TAGS_HIDDEN_KEY, true);
  return changed;
}

type SampleNote = { id: string; title: string; markdown: string; tags: string[] };

/** The sample notes' words. `place` is where this copy keeps them, so the welcome note says it truthfully (a web page or the installed app). */
export function sampleNoteDrafts(place: LocalPlace, sampleTag: string, readingTag: string): SampleNote[] {
  const here = localPlaceWords(place, true);
  const welcome = newId(), howTo = newId(), todo = newId(), reading = newId(), where = newId();
  return [
    {
      id: welcome, tags: [sampleTag],
      title: "歡迎來到 Onden 本機版",
      markdown: [
        "這裡是 Onden 的**本機版**：不用伺服器、不用註冊，打開就能寫。",
        "",
        `> 你寫的內容只存在${here}。換裝置，或清除它儲存的資料，都看不到它們。重要的筆記請到「設定」下載備份。`,
        "",
        "先看這幾則範例：",
        "",
        "- [[快速上手]]：怎麼新增、連結和整理筆記",
        "- [[今天要做的事]]：任務長什麼樣子",
        "- [[讀書筆記：作業系統]]：標籤與連結的用法",
        "- [[資料存在哪裡]]：本機版的限制與搬家方式",
        "",
        "看完不需要的話，可以在設定裡一鍵清掉全部範例。",
      ].join("\n"),
    },
    {
      id: howTo, tags: [sampleTag],
      title: "快速上手",
      markdown: [
        "## 寫筆記",
        "",
        "筆記就是一頁 Markdown，打字時會自動保存。用兩個中括號連到別的筆記，例如 [[歡迎來到 Onden 本機版]]。",
        "",
        "## 整理",
        "",
        "- 按筆記標題下面的「＋」加標籤來分類（在內文打 `#字` 只是文字，不會加標籤）",
        "- 筆記底下可以再放筆記，像資料夾一樣",
        "- 按 ⌘K（或 Ctrl+K）開指令面板，找筆記、跑指令",
        "",
        "## 想改變看法",
        "",
        "同一則筆記可以用白板、表格、看板等不同的檢視來看。",
      ].join("\n"),
    },
    {
      id: todo, tags: [sampleTag],
      title: "今天要做的事",
      markdown: [
        "勾選的行就是任務，會出現在「任務」頁：",
        "",
        "- [ ] 把本機版逛一圈 {task}",
        "- [ ] 寫下第一則自己的筆記 {task}",
        "- [ ] 下載一份備份，看看裡面是什麼 {task}",
        "- [x] 打開 Onden 本機版 {task}",
      ].join("\n"),
    },
    {
      id: reading, tags: [sampleTag, readingTag],
      title: "讀書筆記：作業系統",
      markdown: [
        "## 行程與執行緒",
        "",
        "行程有自己的記憶體空間；同一個行程裡的執行緒共用它。",
        "",
        "## 死結的四個條件",
        "",
        "互斥、持有並等待、不可搶奪、循環等待，四個同時成立才會死結。",
        "",
        "相關：[[快速上手]]",
      ].join("\n"),
    },
    {
      id: where, tags: [sampleTag],
      title: "資料存在哪裡",
      markdown: [
        `本機版把資料放在${here}的私有儲存空間，沒有任何伺服器副本。`,
        "",
        "- 關掉分頁、重新整理：資料還在",
        "- 清除儲存的資料、換裝置：資料不見",
        "- 想帶走：設定 › 資料與備份 › 完整備份，之後可匯入完整版的 Onden",
        "",
        "回到 [[歡迎來到 Onden 本機版]]。",
      ].join("\n"),
    },
  ];
}

/** Zh-TW sample notes: a welcome, a how-to, tasks, a reading note with a tag, and links between them. */
export async function seedSampleNotes(fetchLocal: Fetch, origin: string, place: LocalPlace = "browser"): Promise<void> {
  const post = <T>(path: string, body: unknown) => call<T>(fetchLocal, origin, "POST", path, body);
  const sampleTag = newId();
  const readingTag = newId();
  await retireUnusedSeedTags(fetchLocal, origin);
  await post("/api/tags", { id: sampleTag, name: "範例" });
  await post("/api/tags", { id: readingTag, name: "讀書" });

  const notes = sampleNoteDrafts(place, sampleTag, readingTag);
  for (const note of notes) {
    await post("/api/nodes", { id: note.id, title: note.title, markdown: note.markdown, tag_ids: note.tags });
  }
  await writeAppState(STATE_KEY, { notes: notes.map((n) => n.id), tags: [sampleTag, readingTag] } satisfies SampleRows);
}

/** Remove the sample notes for good (trash, then purge) and put their tags in the trash: the app never purges a tag
 *  definition ("not_purgeable"), so a tag stays in History's trash, out of every list. Notes the person wrote are not touched. */
export async function clearSampleNotes(fetchLocal: Fetch, origin: string): Promise<number> {
  const rows = await readRows();
  if (!rows) return 0;
  let cleared = 0;
  const attempt = async (id: string, purge: boolean) => {
    try {
      await call(fetchLocal, origin, "DELETE", `/api/nodes/${id}`);
      if (purge) {
        // The trash's own 「永久刪除」: the preview lists what would go, and the purge must name exactly that.
        const { ids } = await call<{ ids: string[] }>(fetchLocal, origin, "GET", `/api/nodes/${id}/purge-preview`);
        await call(fetchLocal, origin, "POST", `/api/nodes/${id}/purge`, { expected_ids: ids });
      }
      cleared++;
    } catch {
      // already gone (the person deleted it): nothing to do
    }
  };
  for (const id of rows.notes) await attempt(id, true);
  for (const id of rows.tags) await attempt(id, false);
  await writeAppState(STATE_KEY, { notes: [], tags: [] } satisfies SampleRows);
  return cleared;
}
