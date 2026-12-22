// 「從正文重建，和現存的逐筆比對」（docs/architecture/proposals/derived-from-body-inventory-2026-12-21.md §8）。
//
// 原則是「正文是唯一來源」：存在資料庫裡、卻能從正文算出來的東西（段落列、任務節點、複習卡引用、段落標籤、連結索引與連結邊），
// 在任何一串操作之後都該等於「只拿目前正文、從頭算一次」的結果。這裡的「從頭算」沒有可單獨呼叫的重建入口（盤點文件 §3.2），
// 所以用產品自己的入口當基準：把目前正文原封不動匯入成一則新筆記（POST /api/nodes，`finishNewNote` 走同一條 `syncBlockNodes`），
// 讀出它的衍生資料，和被操作過的那則逐項比對。比對只看正文決定的部分；身分（錨點 id、列 id）、排程、每個人的進度不比，
// 被隱藏的段落列（資料保留，正文沒有那一段）也不比：那是合法的獨立狀態。
//
// 操作（每一步都走真實路由）：改字、加／拿掉標籤、加／拿掉任務字與複習字、勾選（在正文裡勾、從任務頁勾）、搬動段落、
// 刪段落再貼回、匯入一則新筆記、還原舊版本、加／拿掉 `[[連結]]`。
//
// 不變條件（失敗訊息裡的名稱）。「產品對產品」＝拿產品自己的入口算出來的基準比；「獨立」＝不經過「寫入資料庫的衍生」的答案（連結的切分共用 `wikilinkBodies`，和產品的 `extractWikilinks` 是同一個函式）：
//   blocks  （產品對產品）可見的段落列（種類、標籤文字、全文、上一層、自己的標籤名）等於基準
//   tasks   （產品對產品）筆記底下活著的任務（標題、狀態）等於基準；每個可見的任務行都連著一個活著的任務
//   box     （獨立）可見任務行在正文裡的核取方塊 ＝ 它的任務狀態（done 打勾）
//   cards   （產品對產品）每個可見段落「是不是複習卡」等於基準
//   links   （產品對產品）note_link_index 的連結目標（小寫、依字母排序）與連結邊的目標標題等於基準
//   refs    （獨立）note_block_refs ＝ 有效錨點的編號；每個可見段落列的錨點是有效錨點
//   links-body    （獨立）連結目標 ＝ `@onden/markdown` 的 `wikilinkBodies` 從正文讀到的連結（基準和被測者一起壞時，只有它抓得到）
//   model-tasks   （獨立）活著的任務 ＝ 模型裡「有任務字、有核取方塊」的行
//   model-cards   （獨立）複習卡 ＝ 模型裡有複習字的行
//   model-tags    （獨立）每行的段落標籤 ＝ 模型裡那行的標籤（去重、小寫、路徑取最後一段）
//   model-links   （獨立）連結目標 ＝ 模型裡的連結
// `model-*` 只在被操作的那一則筆記上比（匯入的新筆記沒有模型）；錨點等人確認時，只比 `refs`、`links-body`、`model-links`，其餘略過（見 `verify`）。
//
// 重現：PROPS_SEED=<種子> PROPS_RUNS=<次數> ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test \
//         npx vitest run src/test/properties/derivedFromBodyRebuild --maxWorkers=2
// 失敗會印出種子、縮小後的操作序列與兩邊的值。
//
// SAFETY: 只在 *_test 資料庫上跑；其他一律跳過。

import { beforeAll, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { createHash, randomUUID } from "node:crypto";
import { q } from "../../db.js";
import { awaitAllDispatchers } from "../../services/dispatcherQueue.js";
import { ChangeSet, Text } from "@codemirror/state";
import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL, parseBlocks, wikilinkBodies } from "@onden/markdown";
import { withoutLineTrailers } from "@onden/markdown/block-id";
import { checkAsync } from "../helpers/propsConfig.js";
import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";

let WS = "";
vi.mock("../../db.js", async (original) => ({ ...await original<typeof import("../../db.js")>(), getWorkspaceId: async () => WS }));

let sessionExternalId: string | null = null;
vi.mock("../../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: {
      getSession: vi.fn(async () =>
        sessionExternalId
          ? { user: { id: sessionExternalId, name: sessionExternalId, email: `${sessionExternalId}@props.test` } }
          : null),
    },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const { app } = isTestDb ? await import("../../app.js") : { app: null as never };

type Reply = { status: number; body: any; text: string };
async function call(method: string, path: string, json?: unknown): Promise<Reply> {
  sessionExternalId = "props-owner";
  try {
    const res = await app.request(path, {
      method,
      headers: { [CLIENT_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL), ...(json !== undefined ? { "content-type": "application/json" } : {}) },
      body: json !== undefined ? JSON.stringify(json) : undefined,
    });
    const text = await res.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: res.status, body, text };
  } finally {
    sessionExternalId = null;
  }
}
const must = async (method: string, path: string, json?: unknown): Promise<Reply> => {
  const r = await call(method, path, json);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status}: ${r.text.slice(0, 300)}`);
  return r;
};

// ── 模型：一則筆記是一串「行」，每行有字、種類與它 `{…}` 裡的字 ───────────────────────────────────────

type Kind = "para" | "item" | "sub";
type Line = { key: number; text: string; kind: Kind; tags: string[]; task: boolean; taskWord: "task" | "Task"; checked: boolean; card: "" | "review" | "複習"; time: "" | "09:30" | "15:00–16:00" };
type Model = { lines: Line[]; links: number[] };

const TAG_POOL = ["alpha", "Alpha", "beta", "課程/week1"] as const;
const LINK_TITLES = ["Target one", "Target two"] as const;

/** 每行自己的字：同一個 key 永遠同一串字母，而且兩行的字互不相像（錨點靠相似度跟著字走，相近的雙胞胎段落不是這個測試要驗的）。 */
const textOf = (key: number): string => `行${key} ${createHash("sha1").update(`derived-${key}`).digest("hex").slice(0, 20).replace(/[0-9]/g, (d) => "ghijklmnop"[Number(d)]!)}`;

function render(model: Model): string {
  const out: string[] = [];
  let prevListy = false;
  model.lines.forEach((line, i) => {
    const words = [...line.tags, ...(line.task ? [line.taskWord] : []), ...(line.card ? [line.card] : [])];
    const braces = words.length ? ` {${words.join(", ")}}` : "";
    const marker = line.kind === "para" ? "" : line.kind === "item" ? "- " : "  - ";
    const box = line.task && line.kind !== "para" ? `[${line.checked ? "x" : " "}] ` : "";
    const listy = line.kind !== "para";
    if (i > 0 && !(listy && prevListy)) out.push("");
    out.push(`${marker}${box}${line.task && line.kind !== "para" && line.time ? `${line.time} ` : ""}${line.text}${braces}`);
    prevListy = listy;
  });
  for (const t of model.links) { if (out.length) out.push(""); out.push(`見 [[${LINK_TITLES[t]}]]`); prevListy = false; }
  return `${out.join("\n")}\n`;
}

const clone = (m: Model): Model => ({ lines: m.lines.map((l) => ({ ...l, tags: [...l.tags] })), links: [...m.links] });

type Op =
  | { op: "edit"; at: number }
  | { op: "tags"; at: number; tags: number[] }
  | { op: "task"; at: number; on: boolean; bare: boolean; upper: boolean }
  | { op: "card"; at: number; word: 0 | 1 | 2 }
  | { op: "tick"; at: number; via: "text" | "tasks" }
  | { op: "time"; at: number; via: "text" | "tasks"; value: 0 | 1 | 2 }
  | { op: "move"; at: number; to: number }
  | { op: "delete"; at: number }
  | { op: "paste"; from: number; at: number }
  | { op: "add"; kind: Kind; at: number; task: boolean }
  | { op: "import" }
  | { op: "restore"; pick: number }
  | { op: "link"; target: number };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ op: fc.constant("edit" as const), at: fc.nat(9) }) },
  { weight: 4, arbitrary: fc.record({ op: fc.constant("tags" as const), at: fc.nat(9), tags: fc.uniqueArray(fc.nat(TAG_POOL.length - 1), { maxLength: 3 }) }) },
  { weight: 5, arbitrary: fc.record({ op: fc.constant("task" as const), at: fc.nat(9), on: fc.boolean(), bare: fc.boolean(), upper: fc.boolean() }) },
  { weight: 4, arbitrary: fc.record({ op: fc.constant("card" as const), at: fc.nat(9), word: fc.constantFrom(0 as const, 1 as const, 2 as const) }) },
  { weight: 4, arbitrary: fc.record({ op: fc.constant("tick" as const), at: fc.nat(9), via: fc.constantFrom("text" as const, "tasks" as const) }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant("time" as const), at: fc.nat(9), via: fc.constantFrom("text" as const, "tasks" as const), value: fc.constantFrom(0 as const, 1 as const, 2 as const) }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant("move" as const), at: fc.nat(9), to: fc.nat(9) }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant("delete" as const), at: fc.nat(9) }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant("paste" as const), from: fc.nat(9), at: fc.nat(9) }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant("add" as const), kind: fc.constantFrom("para" as const, "item" as const, "sub" as const), at: fc.nat(9), task: fc.boolean() }) },
  { weight: 1, arbitrary: fc.constant({ op: "import" as const }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant("restore" as const), pick: fc.nat(9) }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant("link" as const), target: fc.nat(LINK_TITLES.length - 1) }) },
);
const opsArb = fc.array(opArb, { minLength: 3, maxLength: 12 });

// ── 讀出「正文決定的」衍生資料 ──────────────────────────────────────────────────────────────────

type Derived = {
  blocks: string[];
  tasks: string[];
  unlinkedLiveTasks: string[];
  boxes: Array<{ title: string; written: boolean; done: boolean }>;
  cards: string[];
  linkTargets: string[];
  edgeTitles: string[];
};

async function derivedOf(noteId: string): Promise<Derived> {
  const body = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [noteId])).rows[0]!.markdown;
  const rows = (await q<{ id: string; kind: string; label: string; text_cache: string; task_id: string | null; pkind: string | null; plabel: string | null; tags: string[]; card: boolean }>(
    `SELECT b.id::text, b.kind, b.label, b.text_cache, b.task_id::text, p.kind AS pkind, p.label AS plabel,
            coalesce((SELECT array_agg(lower(t.title) ORDER BY lower(t.title)) FROM block_node_tags bt JOIN content_nodes t ON t.id = bt.tag_id WHERE bt.block_node_id = b.id), '{}') AS tags,
            EXISTS (SELECT 1 FROM function_refs f WHERE f.holder_block_id = b.id AND f.function_id = 'review' AND f.instance = '') AS card
       FROM block_nodes b LEFT JOIN block_nodes p ON p.id = b.parent_block_id
      WHERE b.note_id = $1 AND b.hidden_at IS NULL AND b.detached_note_id IS NULL`, [noteId])).rows;
  const { taskRowById } = await import("../../services/tasksStore.js");
  const taskOf = async (id: string | null) => (id ? await taskRowById(WS, id) : null);
  const blocks: string[] = [], tasks: string[] = [], cards: string[] = [];
  const boxes: Derived["boxes"] = [];
  for (const r of rows) {
    const task = await taskOf(r.task_id);
    const live = task ? (await q(`SELECT 1 FROM content_nodes WHERE id = $1 AND deleted_at IS NULL`, [task.id])).rowCount === 1 : false;
    blocks.push(JSON.stringify([r.kind, r.label, r.text_cache, r.pkind && `${r.pkind}|${r.plabel}`, r.tags, live ? "live-task" : "no-live-task"]));
    if (r.card) cards.push(r.text_cache);
    if (task && live) {
      const line = body.split("\n").find((l) => l.includes(r.label)) ?? "";
      const box = /\[( |x|X)\]/.exec(line);
      boxes.push({ title: task.title, written: box ? box[1] !== " " : false, done: task.status === "done" });
    }
  }
  const children = (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE parent_id = $1 AND deleted_at IS NULL`, [noteId])).rows;
  for (const c of children) {
    const t = await taskOf(c.id);
    if (t) tasks.push(`${t.title}|${t.status}|${t.time ?? ""}|${t.until ?? ""}`);
  }
  const linkedLive = new Set(rows.map((r) => r.task_id).filter((id): id is string => id !== null));
  const unlinkedLiveTasks = children.filter((c) => !linkedLive.has(c.id)).map((c) => c.id);
  const index = (await q<{ link_lc: string[]; link_slug: string[]; stale: boolean }>(`SELECT link_lc, link_slug, stale FROM note_link_index WHERE note_id = $1`, [noteId])).rows[0];
  const edges = (await q<{ title: string }>(
    `SELECT lower(t.title) AS title FROM node_edges e JOIN content_nodes t ON t.id = e.target_node_id WHERE e.source_node_id = $1 AND e.origin = 'wikilink' AND t.deleted_at IS NULL`, [noteId])).rows;
  return {
    blocks: blocks.sort(), tasks: tasks.sort(), unlinkedLiveTasks, boxes, cards: cards.sort(),
    linkTargets: index ? [...index.link_lc].sort() : ["(no index row)"],
    edgeTitles: edges.map((e) => e.title).sort(),
  };
}

type Violation = { rule: string; detail: string };

/** 不經過「寫入資料庫的衍生」的答案：連結從正文讀（`wikilinkBodies`）；有模型時，任務、卡、標籤、連結都和模型比。 */
function independentRules(live: Derived, body: string, where: string, model: Model | undefined): Violation[] {
  const out: Violation[] = [];
  const differ = (rule: string, want: unknown, got: unknown) => {
    if (JSON.stringify(want) !== JSON.stringify(got)) out.push({ rule, detail: `${where}\n  body: ${JSON.stringify(body)}\n  應該: ${JSON.stringify(want)}\n  現存: ${JSON.stringify(got)}` });
  };
  const uniqueSorted = (xs: string[]) => [...new Set(xs)].sort();
  const wanted = uniqueSorted(wikilinkBodies(body).map((b) => b.split("|")[0]!.trim().normalize("NFC").toLowerCase()));
  differ("links-body", wanted, uniqueSorted(live.linkTargets));
  differ("links-body", wanted.filter((t) => LINK_TITLES.some((x) => x.toLowerCase() === t)), uniqueSorted(live.edgeTitles));
  if (!model) return out;
  const task = (l: Line) => l.task && l.kind !== "para";
  differ("model-tasks", model.lines.filter(task).map((l) => l.text).sort(), live.tasks.map((t) => t.split("|")[0]!).sort());
  const cardLines = model.lines.filter((l) => l.card);
  differ("model-cards", cardLines.map((l) => l.text).sort(), cardLines.map((l) => l.text).filter((t) => live.cards.some((c) => c.includes(t))).sort());
  differ("model-cards", cardLines.length, live.cards.length);
  const rows = live.blocks.map((b) => JSON.parse(b) as [string, string, string, string | null, string[], string]);
  for (const l of model.lines) {
    const want = uniqueSorted(l.tags.map((t) => t.split("/").at(-1)!.toLowerCase()));
    const row = rows.find((r) => r[1].includes(l.text));
    differ("model-tags", { line: l.key, tags: want }, { line: l.key, tags: row ? row[4] : [] });
  }
  differ("model-links", uniqueSorted(model.links.map((t) => LINK_TITLES[t]!.toLowerCase())), uniqueSorted(live.linkTargets));
  return out;
}

/** 把這則筆記現在的正文匯入成一則新筆記（基準），比兩邊；基準比完就丟進垃圾桶。 */
const stats = { compared: 0, pendingSkipped: 0 };

/** `pending`: 錨點是 `maybe`／`lost`（人還沒確認的「找不到的段落」，blockNodes.ts syncBlockNodes 不另建第二列）的筆記，現存的段落列和任務
 *  本來就可能和重新算的不同，那是等人確認的狀態。隨機跑時略過它（`skip`，並計數）；`compare` 讓釘住的已知失敗案例照比。 */
async function verify(noteId: string, where: string, pending: "skip" | "compare" = "skip", model?: Model): Promise<Violation[]> {
  const body = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [noteId])).rows[0]!.markdown;
  // 自己的不變條件，和基準無關：錨點編號索引等於有效錨點的編號；每個可見段落列的錨點是這則筆記的有效錨點
  const validAnchors = (await q<{ anchor_id: string }>(`SELECT anchor_id FROM block_anchors WHERE note_id = $1 AND status = 'valid' ORDER BY anchor_id`, [noteId])).rows.map((r) => r.anchor_id);
  const indexed = (await q<{ block_ref: string }>(`SELECT block_ref FROM note_block_refs WHERE note_id = $1 ORDER BY block_ref`, [noteId])).rows.map((r) => r.block_ref);
  const early: Violation[] = [];
  if (JSON.stringify(validAnchors) !== JSON.stringify(indexed)) early.push({ rule: "refs", detail: `${where}\n  note_block_refs ${JSON.stringify(indexed)} ≠ 有效錨點 ${JSON.stringify(validAnchors)}` });
  const strays = (await q<{ block_ref: string }>(`SELECT block_ref FROM block_nodes WHERE note_id = $1 AND hidden_at IS NULL AND detached_note_id IS NULL AND block_ref <> ALL($2::text[])`, [noteId, validAnchors])).rows;
  if (strays.length) early.push({ rule: "refs", detail: `${where}\n  可見的段落列沒有對應的有效錨點: ${JSON.stringify(strays.map((r) => r.block_ref))}` });
  const waiting = (await q(`SELECT 1 FROM block_anchors WHERE note_id = $1 AND status <> 'valid' LIMIT 1`, [noteId])).rowCount ?? 0;
  if (waiting > 0 && pending === "skip") {
    // 錨點等人確認時，段落列、任務、卡、標籤、方塊本來就可能和重新算的不同（略過）；連結和錨點無關，仍然要比（只用獨立的答案，不必建基準）
    stats.pendingSkipped++;
    return [...early, ...independentRules(await derivedOf(noteId), body, where, model).filter((v) => v.rule === "links-body" || v.rule === "model-links")];
  }
  stats.compared++;
  const base = (await must("POST", "/api/nodes", { title: `基準 ${randomUUID().slice(0, 8)}`, markdown: body })).body.id as string;
  await awaitAllDispatchers();
  const out: Violation[] = [...early];
  const anchors = (await q<{ status: string; from_utf16: number }>(`SELECT status, from_utf16 FROM block_anchors WHERE note_id = $1 ORDER BY from_utf16`, [noteId])).rows;
  try {
    const [live, fresh] = [await derivedOf(noteId), await derivedOf(base)];
    const same = (rule: string, a: unknown, b: unknown) => {
      if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ rule, detail: `${where}\n  body: ${JSON.stringify(body)}\n  錨點: ${JSON.stringify(anchors.map((a) => `${a.status}@${a.from_utf16}`))}\n  現存:   ${JSON.stringify(a)}\n  重新算: ${JSON.stringify(b)}` });
    };
    same("blocks", live.blocks, fresh.blocks);
    same("tasks", live.tasks, fresh.tasks);
    if (live.unlinkedLiveTasks.length) out.push({ rule: "tasks", detail: `${where}\n  body: ${JSON.stringify(body)}\n  活著的任務沒有任何可見的任務行連著它: ${JSON.stringify(live.unlinkedLiveTasks)}` });
    for (const b of live.boxes) if (b.written !== b.done) out.push({ rule: "box", detail: `${where}\n  body: ${JSON.stringify(body)}\n  任務「${b.title}」正文的方塊 ${b.written ? "打勾" : "沒勾"}，任務狀態 ${b.done ? "done" : "不是 done"}` });
    same("cards", live.cards, fresh.cards);
    same("links", [live.linkTargets, live.edgeTitles], [fresh.linkTargets, fresh.edgeTitles]);
    out.push(...independentRules(live, body, where, model));
  } finally {
    await call("DELETE", `/api/nodes/${base}`);
  }
  return out;
}

// ── 套用操作 ────────────────────────────────────────────────────────────────────────────────────

type Run = { noteId: string; model: Model; graveyard: Line[]; saved: Array<{ markdown: string; model: Model }>; nextKey: number; imported: string[] };

const clamp = (n: number, len: number): number => (len === 0 ? 0 : n % len);

async function save(run: Run): Promise<void> {
  const markdown = render(run.model);
  await must("PATCH", `/api/nodes/${run.noteId}`, { markdown });
  const stored = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [run.noteId])).rows[0]!.markdown;
  run.saved.push({ markdown: stored, model: clone(run.model) });
}

async function apply(run: Run, op: Op): Promise<string | null> {
  const m = run.model;
  const line = (at: number): Line | undefined => m.lines[clamp(at, m.lines.length)];
  switch (op.op) {
    case "edit": { const l = line(op.at); if (!l) return null; l.text = `${textOf(l.key)} 改${run.nextKey++}`; await save(run); return `edit line ${l.key}`; }
    case "tags": { const l = line(op.at); if (!l) return null; l.tags = op.tags.map((i) => TAG_POOL[i]!); await save(run); return `tags of line ${l.key} = ${l.tags.join("/")}`; }
    case "task": {
      // `bare`: 段落只寫 `{task}`、沒有核取方塊（任務字要配核取方塊才算任務行）；否則段落升成清單項目，帶方塊
      const l = line(op.at); if (!l) return null;
      l.task = op.on; l.taskWord = op.upper ? "Task" : "task";
      if (op.on && l.kind === "para" && !op.bare) l.kind = "item";
      await save(run); return `task ${op.on ? "on" : "off"} of line ${l.key} (${l.kind}, word ${l.taskWord})`;
    }
    case "card": { const l = line(op.at); if (!l) return null; l.card = (["", "review", "複習"] as const)[op.word]; await save(run); return `card word of line ${l.key} = ${l.card || "none"}`; }
    case "tick": {
      const l = line(op.at);
      if (!l || !l.task || l.kind === "para") return null;
      if (op.via === "text") { l.checked = !l.checked; await save(run); return `tick line ${l.key} in the text`; }
      const row = (await q<{ task_id: string | null }>(`SELECT task_id::text FROM block_nodes WHERE note_id = $1 AND hidden_at IS NULL AND text_cache LIKE $2 LIMIT 1`, [run.noteId, `%${l.text}%`])).rows[0];
      if (!row?.task_id) return null;
      l.checked = !l.checked;
      await must("PATCH", `/api/tasks/${row.task_id}`, { status: l.checked ? "done" : "todo" });
      const stored = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [run.noteId])).rows[0]!.markdown;
      run.saved.push({ markdown: stored, model: clone(m) });
      return `tick line ${l.key} from the task`;
    }
    case "time": {
      const l = line(op.at);
      if (!l || !l.task || l.kind === "para") return null;
      const value = (["", "09:30", "15:00–16:00"] as const)[op.value];
      if (op.via === "text") { l.time = value; await save(run); return `time of line ${l.key} = ${value || "none"} in the text`; }
      const row = (await q<{ task_id: string | null }>(`SELECT task_id::text FROM block_nodes WHERE note_id = $1 AND hidden_at IS NULL AND text_cache LIKE $2 LIMIT 1`, [run.noteId, `%${l.text}%`])).rows[0];
      if (!row?.task_id) return null;
      const [time, until] = value === "" ? [null, null] : value.includes("–") ? value.split("–") as [string, string] : [value, null];
      await must("PATCH", `/api/tasks/${row.task_id}`, { time, until });
      l.time = value;
      const stored = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [run.noteId])).rows[0]!.markdown;
      run.saved.push({ markdown: stored, model: clone(m) });
      return `time of line ${l.key} = ${value || "none"} from the task`;
    }
    case "move": {
      if (m.lines.length < 2) return null;
      const from = clamp(op.at, m.lines.length), to = clamp(op.to, m.lines.length);
      const [l] = m.lines.splice(from, 1); m.lines.splice(to, 0, l!); await save(run); return `move line ${l!.key} ${from}->${to}`;
    }
    case "delete": { const at = clamp(op.at, m.lines.length); if (m.lines.length === 0) return null; const [l] = m.lines.splice(at, 1); run.graveyard.push(l!); await save(run); return `delete line ${l!.key}`; }
    case "paste": {
      if (run.graveyard.length === 0) return null;
      const [l] = run.graveyard.splice(clamp(op.from, run.graveyard.length), 1);
      // 還原舊版本之後，模型回到有這一行的版本；這時再貼回會得到兩行一模一樣的文字，
      // 而比對規則用文字對應行（`derivedOf` 的方塊對照），兩行同字時會對錯行。那是測試的限制，不是產品行為，所以略過。
      if (m.lines.some((x) => x.key === l!.key)) return null;
      m.lines.splice(clamp(op.at, m.lines.length + 1), 0, l!); await save(run); return `paste back line ${l!.key}`;
    }
    case "add": {
      const key = run.nextKey++;
      const l: Line = { key, text: textOf(key), kind: op.kind, tags: [], task: op.task && op.kind !== "para", taskWord: "task", checked: false, card: "", time: "" };
      m.lines.splice(clamp(op.at, m.lines.length + 1), 0, l); await save(run); return `add ${op.kind} line ${key}${l.task ? " (task)" : ""}`;
    }
    case "import": {
      // 匯入：同一份正文（洗過牌、勾選全清）進一則新筆記，和被操作的那則一樣要通過比對
      const copy = clone(m); copy.lines.reverse(); for (const l of copy.lines) l.checked = false;
      const id = (await must("POST", "/api/nodes", { title: `匯入 ${randomUUID().slice(0, 8)}`, markdown: render(copy) })).body.id as string;
      run.imported.push(id); return "import a note";
    }
    case "restore": {
      const versions = ((await must("GET", `/api/nodes/${run.noteId}/versions?raw=1`)).body as Array<{ id: string; markdown: string }>);
      const known = versions.flatMap((v) => { const s = run.saved.find((x) => x.markdown === v.markdown); return s ? [{ id: v.id, s }] : []; });
      if (known.length === 0) return null;
      const pick = known[clamp(op.pick, known.length)]!;
      await must("POST", `/api/nodes/${run.noteId}/versions/${pick.id}/restore`, { restore_title: false });
      run.model = clone(pick.s.model);
      const stored = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [run.noteId])).rows[0]!.markdown;
      run.saved.push({ markdown: stored, model: clone(run.model) });
      return "restore an older version";
    }
    case "link": { m.links = m.links.includes(op.target) ? m.links.filter((t) => t !== op.target) : [...m.links, op.target]; await save(run); return `toggle link ${op.target}`; }
  }
}

/** 調查用：`PROPS_SKIP=blocks,tasks` 讓整條規則不計入失敗。預設是空的，三個已知差異（F1、F2）各有自己的固定案例，隨機跑不略過任何規則。 */
const KNOWN_FAILING = new Set<string>(process.env.PROPS_SKIP?.split(",").filter(Boolean) ?? []);

async function newRun(): Promise<Run> {
  const noteId = (await must("POST", "/api/nodes", { title: `雙真相 ${randomUUID().slice(0, 8)}`, markdown: "" })).body.id as string;
  const seed: Line[] = [
    { key: 1, text: textOf(1), kind: "item", tags: [], task: true, taskWord: "task", checked: false, card: "", time: "" },
    { key: 2, text: textOf(2), kind: "para", tags: ["alpha"], task: false, taskWord: "task", checked: false, card: "", time: "" },
    { key: 3, text: textOf(3), kind: "item", tags: [], task: false, taskWord: "task", checked: false, card: "review", time: "" },
  ];
  const run: Run = { noteId, model: { lines: seed, links: [] }, graveyard: [], saved: [], nextKey: 4, imported: [] };
  await save(run);
  await awaitAllDispatchers();
  return run;
}

async function runOps(ops: Op[]): Promise<Violation[]> {
  const run = await newRun();
  for (const [i, op] of ops.entries()) {
    const label = await apply(run, op);
    if (label === null) continue;
    await awaitAllDispatchers();
    const where = `step ${i + 1}: ${label}  ${JSON.stringify(op)}`;
    const bad = (await verify(run.noteId, where, "skip", run.model)).filter((v) => !KNOWN_FAILING.has(v.rule));
    if (bad.length) return bad;
    if (op.op === "import") {
      const id = run.imported[run.imported.length - 1]!;
      const importedBad = (await verify(id, `${where} (the imported note)`)).filter((v) => !KNOWN_FAILING.has(v.rule));
      if (importedBad.length) return importedBad;
    }
  }
  return [];
}

// ── 行尾 `{…}` 的固定案例（盤點文件 §7：同一段正文在不同讀法下的結果）──────────────────────────────────
// 每個案例是一行正文。`server` 是真實存檔之後資料庫裡的樣子（可見段落列的標籤名、有沒有活著的任務、是不是複習卡）；
// 釘住現況：改了規則就要同時改這張表和文件。`shown` 是「行尾 `{…}` 從顯示文字（摘要、片段、反向連結預覽、匯出）裡被拿掉了嗎」，
// 讀法在 @onden/markdown 的 withoutLineTrailers；`block` 是段落解析器（parseBlocks）把它當成段落標籤。
type Reading = { tags: string[] | null; task: boolean; card: boolean };
const BRACE_CASES: Array<{ line: string; server: Reading; shown: boolean; block: boolean }> = [
  { line: "- [ ] 買牛奶 {task}", server: { tags: [], task: true, card: false }, shown: true, block: true },
  { line: "- [ ] 買牛奶 {Task}", server: { tags: [], task: true, card: false }, shown: true, block: true },
  { line: "- [ ] 買牛奶 { task }", server: { tags: [], task: true, card: false }, shown: true, block: true },
  { line: "- [ ] 買牛奶 {#task}", server: { tags: null, task: false, card: false }, shown: false, block: false },
  { line: "- [ ] 買牛奶 ｛task｝", server: { tags: null, task: false, card: false }, shown: false, block: false },
  { line: "- [ ] 買牛奶 {好 task}", server: { tags: ["好 task"], task: false, card: false }, shown: true, block: true },
  { line: "- [ ] 買牛奶 {alpha, task}", server: { tags: ["alpha"], task: true, card: false }, shown: true, block: true },
  { line: "- [ ] 買牛奶 {task, review}", server: { tags: [], task: true, card: true }, shown: true, block: true },
  { line: "- [ ] 買牛奶 {task} {review}", server: { tags: [], task: false, card: true }, shown: true, block: true },
  { line: "- [ ] 買牛奶 {review} {task}", server: { tags: [], task: true, card: false }, shown: true, block: true },
  { line: "- 買牛奶 {task}", server: { tags: [], task: false, card: false }, shown: true, block: true },
  { line: "段落 {task}", server: { tags: [], task: false, card: false }, shown: true, block: true },
  { line: "段落 {review}", server: { tags: [], task: false, card: true }, shown: true, block: true },
  { line: "段落 {Review}", server: { tags: [], task: false, card: true }, shown: true, block: true },
  { line: "段落 {複習}", server: { tags: [], task: false, card: true }, shown: true, block: true },
  { line: "段落 {preview}", server: { tags: ["preview"], task: false, card: false }, shown: true, block: true },
  { line: "段落 {alpha, Alpha}", server: { tags: ["alpha"], task: false, card: false }, shown: true, block: true },
  { line: "段落 {alpha,}", server: { tags: ["alpha"], task: false, card: false }, shown: true, block: true },
  { line: "段落 {課程/week1}", server: { tags: ["week1"], task: false, card: false }, shown: true, block: true },
  { line: "段落 {}", server: { tags: null, task: false, card: false }, shown: false, block: false },
  { line: "段落 {a} 後面還有字", server: { tags: null, task: false, card: false }, shown: false, block: false },
  { line: "段落 \\{alpha\\}", server: { tags: null, task: false, card: false }, shown: false, block: false },
  { line: "段落 `{alpha}`", server: { tags: null, task: false, card: false }, shown: false, block: false },
  { line: "# 標題 {alpha}", server: { tags: ["alpha"], task: false, card: false }, shown: true, block: true },
  { line: "# 標題 {task}", server: { tags: [], task: false, card: false }, shown: true, block: true },
  { line: "> 引用 {alpha}", server: { tags: ["alpha"], task: false, card: false }, shown: true, block: true },
  // `key: value` 形式：isTagList 認得它是標籤清單，但 splitTags 把有冒號的項目丟掉，所以不成為段落；顯示文字卻把它當標籤拿掉。
  { line: "段落 {status: draft}", server: { tags: null, task: false, card: false }, shown: true, block: false },
  { line: "- [ ] 買牛奶 {task: x}", server: { tags: null, task: false, card: false }, shown: true, block: false },
];

async function readBraceCase(line: string): Promise<Reading> {
  const id = (await must("POST", "/api/nodes", { title: `括號 ${randomUUID().slice(0, 8)}`, markdown: `${line}\n` })).body.id as string;
  await awaitAllDispatchers();
  const d = await derivedOf(id);
  const rows = d.blocks.map((b) => JSON.parse(b) as [string, string, string, string | null, string[], string]);
  if (rows.length === 0) return { tags: null, task: false, card: false };
  return { tags: rows.flatMap((r) => r[4]), task: rows.some((r) => r[5] === "live-task"), card: d.cards.length > 0 };
}

describe.skipIf(!isTestDb)("正文是唯一來源：衍生資料和「只拿正文從頭算」一致（真實存檔路由、資料庫）", () => {
  beforeAll(async () => {
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Props derived', $1) RETURNING id::text`, [`props-derived-${randomUUID()}`])).rows[0]!.id;
    expect((await call("GET", "/api/spaces")).status).toBe(200);
    for (const title of LINK_TITLES) await must("POST", "/api/nodes", { title, markdown: "" });
  });

  // 先跑一段固定的劇本：比對只有在看得到東西時才有意義（空筆記兩邊都空，永遠相等）。
  it("固定劇本：任務字、複習字、勾選、搬動、刪掉再貼回、還原之後，段落列、任務、複習卡、連結和重新算的一樣", async () => {
    const run = await newRun();
    const steps: Op[] = [
      { op: "task", at: 2, on: true, bare: false, upper: false }, { op: "card", at: 1, word: 1 }, { op: "tags", at: 0, tags: [0, 2] },
      { op: "tick", at: 0, via: "text" }, { op: "tick", at: 0, via: "tasks" }, { op: "move", at: 0, to: 2 },
      { op: "delete", at: 1 }, { op: "paste", from: 0, at: 0 }, { op: "link", target: 0 }, { op: "card", at: 2, word: 0 },
      { op: "restore", pick: 1 }, { op: "import" },
    ];
    for (const [i, op] of steps.entries()) {
      const label = await apply(run, op);
      expect(label, `step ${i + 1} ${JSON.stringify(op)} applied`).not.toBeNull();
      await awaitAllDispatchers();
      const bad = (await verify(run.noteId, `step ${i + 1}: ${label}`, "skip", run.model)).filter((v) => !KNOWN_FAILING.has(v.rule));
      expect(bad, bad[0]?.detail).toEqual([]);
    }
    const seen = await derivedOf(run.noteId);
    expect(seen.blocks.length, "the script leaves paragraph rows to compare").toBeGreaterThan(0);
    expect(seen.tasks.length, "the script leaves a task to compare").toBeGreaterThan(0);
    expect(seen.cards.length + seen.linkTargets.length, "the script leaves a card or a link to compare").toBeGreaterThan(0);
  }, 170_000);

  // 「拿掉」的固定劇本：加字的步驟隨機跑也容易碰到，但「拿掉任務字／複習字／標籤之後，任務進垃圾桶、引用收回、標籤刪掉」要在預設跑法
  // （10 次、固定種子）就看得到，所以寫成固定步驟，每一步都比對，並且直接斷言那一步留下的東西。
  it("固定劇本二：拿掉標籤、複習字、任務字之後，標籤、卡、任務都跟著收回；再加回來又出現", async () => {
    const run = await newRun();
    const tagsOfLine2 = async (): Promise<string[]> => {
      const d = await derivedOf(run.noteId);
      const row = d.blocks.map((b) => JSON.parse(b) as [string, string, string, string | null, string[], string]).find((r) => r[1].includes(textOf(2)));
      return row ? row[4] : [];
    };
    const steps: Array<{ op: Op; then: (d: Derived) => Promise<void> | void }> = [
      { op: { op: "tags", at: 1, tags: [0, 3] }, then: async () => expect(await tagsOfLine2()).toEqual(["alpha", "week1"]) },
      { op: { op: "tags", at: 1, tags: [0] }, then: async () => expect(await tagsOfLine2(), "拿掉一個標籤").toEqual(["alpha"]) },
      { op: { op: "tags", at: 1, tags: [] }, then: async () => expect(await tagsOfLine2(), "拿掉全部標籤").toEqual([]) },
      // 第三行先帶一個標籤，拿掉複習字之後它仍是可見的段落列：被隱藏的列上留著的引用看不到，要列還在，才看得出引用有沒有收回
      { op: { op: "tags", at: 2, tags: [0] }, then: (d) => expect(d.cards.length, "第三行是卡").toBe(1) },
      { op: { op: "card", at: 2, word: 0 }, then: (d) => { expect(d.blocks.filter((b) => b.includes(textOf(3))).length, "第三行還是可見的段落列").toBe(1); expect(d.cards, "拿掉複習字，卡收回").toEqual([]); } },
      { op: { op: "card", at: 2, word: 2 }, then: (d) => expect(d.cards.length, "寫回複習字，卡又出現").toBe(1) },
      { op: { op: "task", at: 0, on: false, bare: false, upper: false }, then: (d) => expect(d.tasks, "拿掉任務字，任務進垃圾桶").toEqual([]) },
      { op: { op: "task", at: 0, on: true, bare: false, upper: false }, then: (d) => expect(d.tasks.length, "寫回任務字，任務又出現").toBe(1) },
    ];
    for (const [i, step] of steps.entries()) {
      const label = await apply(run, step.op);
      expect(label, `step ${i + 1} ${JSON.stringify(step.op)} applied`).not.toBeNull();
      await awaitAllDispatchers();
      const bad = (await verify(run.noteId, `step ${i + 1}: ${label}`, "compare", run.model)).filter((v) => !KNOWN_FAILING.has(v.rule));
      expect(bad, bad[0]?.detail).toEqual([]);
      await step.then(await derivedOf(run.noteId));
    }
    // 還原舊版本：先把卡和任務字都拿掉，再還原到「任務、卡、標籤都在」的那一版；還原也要像存檔一樣重算段落列、任務、卡
    const keep = run.saved[run.saved.length - 1]!;
    for (const op of [{ op: "card", at: 2, word: 0 }, { op: "task", at: 0, on: false, bare: false, upper: false }] as Op[]) {
      const label = await apply(run, op);
      await awaitAllDispatchers();
      const bad = (await verify(run.noteId, `before the restore: ${label}`, "compare", run.model)).filter((v) => !KNOWN_FAILING.has(v.rule));
      expect(bad, bad[0]?.detail).toEqual([]);
    }
    const gone = await derivedOf(run.noteId);
    expect(gone.tasks, "the task is in the trash before the restore").toEqual([]);
    expect(gone.cards, "the card is gone before the restore").toEqual([]);
    const versions = (await must("GET", `/api/nodes/${run.noteId}/versions?raw=1`)).body as Array<{ id: string; markdown: string }>;
    const version = versions.find((v) => v.markdown === keep.markdown);
    expect(version, "the version to go back to is in the history").toBeDefined();
    await must("POST", `/api/nodes/${run.noteId}/versions/${version!.id}/restore`, { restore_title: false });
    run.model = clone(keep.model);
    await awaitAllDispatchers();
    const restoredBad = (await verify(run.noteId, "restored the version with the task and the card", "compare", run.model)).filter((v) => !KNOWN_FAILING.has(v.rule));
    expect(restoredBad, restoredBad[0]?.detail).toEqual([]);
    const back = await derivedOf(run.noteId);
    expect(back.tasks.length, "the restore brings the task back").toBe(1);
    expect(back.cards.length, "the restore brings the card back").toBe(1);
  }, 170_000);

  // F1（盤點文件 §6.3）：整篇存檔（只送全文，沒有編輯器的 ChangeSet）把帶 `{標籤}` 的段落改成帶核取方塊與 `{task}` 的清單項目。
  // 錨點對不上（種類變了）而成為 `maybe`，那一行沒有段落列、沒有任務；同一份正文匯入成新筆記卻有。
  // 機制是寫明的設計（blockNodes.ts：`maybe`／`lost` 的錨點保留它的列，不另建第二列；block-nodes.md「不會被默默換掉」）；
  // 這個可見後果算不算缺陷，擁有者還沒決定。下面兩個案例：第一個釘住「現況就是這樣」（連失敗的原因一起釘，免得別的錯也讓它綠），
  // 第二個是「該一致」的不變條件，目前紅；擁有者決定後，哪一個改掉都會讓另一個提醒。
  const f1Body = async (run: Run): Promise<void> => { await apply(run, { op: "task", at: 1, on: true, bare: false, upper: false }); await awaitAllDispatchers(); };
  const anchorStates = async (id: string): Promise<string[]> => (await q<{ status: string }>(`SELECT status FROM block_anchors WHERE note_id = $1 ORDER BY from_utf16`, [id])).rows.map((r) => r.status);

  it("F1 現況（整篇存檔）：錨點成為 maybe，任務行沒有段落列也沒有任務，不一致的規則只有 blocks 與 tasks", async () => {
    const run = await newRun();
    await f1Body(run);
    expect(await anchorStates(run.noteId)).toContain("maybe");
    const bad = await verify(run.noteId, "F1 whole-body save", "compare");
    expect([...new Set(bad.map((v) => v.rule))].sort()).toEqual(["blocks", "tasks"]);
  }, 120_000);

  itFailsBecause(/F1 whole-body save/)("F1 該一致（待擁有者決定）：整篇存檔把有標籤的段落改成任務行，段落列與任務和重新算的一樣", async () => {
    const run = await newRun();
    await f1Body(run);
    const bad = await verify(run.noteId, "F1 whole-body save", "compare");
    expect(bad, bad[0]?.detail).toEqual([]);
  }, 120_000);

  // 同一份最終文字，兩條存檔路徑：整篇存檔（只送全文）與編輯器的存檔（全文加 `body_change`，一個 ChangeSet）。
  // ChangeSet 把第二行改成任務行（行首加 `- [ ] `、`{alpha}` 加 `, task`），並刪掉行與行之間的兩個空行，所以結果和 F1 整篇存檔的文字逐字相同
  // （`render` 把相鄰的清單項目接在一起）。兩個放在同一個測試裡，才釘得出「差在 ChangeSet」：帶 ChangeSet 時錨點跟著精確的位置走，不會成為 `maybe`。
  it("F1：同一份最終文字，整篇存檔的錨點成為 maybe，帶編輯器 ChangeSet 的存檔錨點全是 valid、和重新算的一樣", async () => {
    const csRun = await newRun();
    const before = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [csRun.noteId])).rows[0]!.markdown;
    const modelAfter = clone(csRun.model);
    modelAfter.lines[1]!.task = true;
    modelAfter.lines[1]!.kind = "item";
    const whole = render(modelAfter);
    expect(whole, "the edit changes the text").not.toBe(before);
    const at2 = before.indexOf(textOf(2));
    const at3 = before.indexOf(textOf(3));
    const close = before.indexOf("}", at2);
    const changes = ChangeSet.of([
      { from: at2 - 2, to: at2 - 1 },             // 第一行與第二行之間的空行
      { from: at2, insert: "- [ ] " },
      { from: close, insert: ", task" },
      { from: at3 - 4, to: at3 - 3 },             // 第二行與第三行之間的空行（第三行行首是 `- `）
    ], before.length);
    const after = changes.apply(Text.of(before.split("\n"))).toString();
    expect(after, "the ChangeSet makes the whole-body text, letter for letter").toBe(whole);
    await must("PATCH", `/api/nodes/${csRun.noteId}`, { markdown: after, body_change: { changes: changes.toJSON(), device: "props" } });
    await awaitAllDispatchers();
    expect(await anchorStates(csRun.noteId), "with the ChangeSet the anchors follow the edit").toEqual(["valid", "valid", "valid"]);
    const csBad = await verify(csRun.noteId, "F1 text saved with an editor ChangeSet", "compare");
    expect(csBad, csBad[0]?.detail).toEqual([]);

    const plainRun = await newRun();
    await must("PATCH", `/api/nodes/${plainRun.noteId}`, { markdown: whole });
    await awaitAllDispatchers();
    expect(await anchorStates(plainRun.noteId), "the same text saved whole: one anchor waits for a person").toContain("maybe");
    const plainBad = await verify(plainRun.noteId, "F1 same text saved whole", "compare");
    expect([...new Set(plainBad.map((v) => v.rule))].sort()).toEqual(["blocks", "tasks"]);
  }, 120_000);

  it("行尾 {…} 的固定案例：存檔後的段落列、標籤、任務、複習卡和表上寫的一樣", async () => {
    const got: Array<{ line: string; reading: Reading }> = [];
    for (const c of BRACE_CASES) got.push({ line: c.line, reading: await readBraceCase(c.line) });
    expect(got).toEqual(BRACE_CASES.map((c) => ({ line: c.line, reading: c.server })));
  }, 170_000);

  it("行尾 {…}：段落解析器與顯示文字的讀法各自對這一行的判斷（表上寫的現況）", () => {
    for (const c of BRACE_CASES) {
      const block = parseBlocks(c.line).some((b) => b.tagSource === "braces" && b.tags.length > 0);
      const shown = withoutLineTrailers(c.line) !== c.line;
      expect({ line: c.line, block, shown }).toEqual({ line: c.line, block: c.block, shown: c.shown });
    }
  });

  // F2（盤點文件 §6.2 J1、§7）：同一行行尾的 `{key: value}`。段落解析器與渲染器是刻意預留它（`blocks.ts` 註解、`block-nodes.md`
  // 「以後段落要帶屬性也放這裡」），所以不當標籤、渲染時留在文字裡；但顯示文字（摘要、片段、反向連結預覽、匯出）靠 `isTagList` 把它當標籤剝掉，
  // 而且找不到任何決定紀錄說該不該剝。這個不變條件（「顯示文字剝掉的 ⇒ 解析器認得」）是這張盤點自己訂的，不是已記錄的決定：
  // 擁有者決定 `{key: value}` 該是什麼之後，哪一邊改掉，這個案例都會變綠、`it.fails` 就失敗來提醒。上面的現況表已釘住它的現在樣子。
  itFailsBecause(/expected \{ line: '段落 \{status: draft\}', …\(\d+\) \} to deeply equal \{ line: '段落 \{status: draft\}'/)("F2 該一致（待擁有者決定）：顯示文字拿掉的行尾 {…}，就該是段落解析器認得的標籤", () => {
    for (const c of BRACE_CASES) {
      const block = parseBlocks(c.line).some((b) => b.tagSource === "braces" && b.tags.length > 0);
      const shown = withoutLineTrailers(c.line) !== c.line;
      expect({ line: c.line, shown }).toEqual({ line: c.line, shown: block });
    }
  });

  // 刻意的界線（盤點文件 §6.5）：正文超過 BLOCK_PARSE_MAX（32,000 字元，`blocks.ts`）時，存檔不再讀段落，「列留在原樣」
  // （block-nodes.md「上限是永久的界線」），所以不和「重新算」比；這不是不一致。這裡釘兩件事：
  // ① 超過上限時，那一行任務行已不在正文，列和任務仍在（保留，不重算）；② 正文縮回上限以下再存一次，列和任務自己對齊到重新算的結果。
  it("長筆記的界線：超過 32,000 字元時不重算（列與任務留著），縮回之後再存一次就對齊", async () => {
    const noteId = (await must("POST", "/api/nodes", { title: `長 ${randomUUID().slice(0, 8)}`, markdown: "- [ ] 長筆記裡的任務 {task}\n" })).body.id as string;
    await awaitAllDispatchers();
    const filler = Array.from({ length: 700 }, (_, i) => `第 ${i} 段 ${"字".repeat(40)}`).join("\n\n");
    await must("PATCH", `/api/nodes/${noteId}`, { markdown: `${filler}\n` });
    await awaitAllDispatchers();
    expect(filler.length, "the body is past the limit").toBeGreaterThan(32_000);
    const kept = await derivedOf(noteId);
    expect(kept.blocks.length, "the old paragraph row stays as it was").toBe(1);
    expect(kept.tasks.length, "the old task stays as it was").toBe(1);
    // 縮回：存一份短的、有標籤的正文
    await must("PATCH", `/api/nodes/${noteId}`, { markdown: "短筆記 {alpha}\n" });
    await awaitAllDispatchers();
    const bad = await verify(noteId, "the note shrank below the limit and was saved again", "compare");
    expect(bad, bad[0]?.detail).toEqual([]);
    expect((await derivedOf(noteId)).tasks, "the task line is gone, the task with it").toEqual([]);
  }, 120_000);

  it(`隨機操作序列：每一步之後衍生資料等於重新算的（${process.env.PROPS_RUNS ?? "10"} 次）`, { timeout: 600_000 }, async () => {
    await checkAsync(
      fc.asyncProperty(opsArb, async (ops) => {
        const bad = await runOps(ops);
        if (bad.length) throw new Error(`${bad[0]!.rule}: ${bad[0]!.detail}`);
      }),
      // 每次約 1.5–2 秒（PGlite）：預設 10 次；`test:props:long`（PROPS_RUNS=5000）也最多跑 150 次，免得一個檔案吃掉整個長跑分片的時限
      process.env.PROPS_RUNS ? 150 : 10,
    );
    console.log(`derivedFromBodyRebuild: compared ${stats.compared} steps, skipped ${stats.pendingSkipped} (anchor waiting for a person)`);
    expect(stats.compared, "the property compared steps, not only skipped them").toBeGreaterThan(0);
  });
});
