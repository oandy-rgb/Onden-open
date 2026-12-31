// A random workspace made through a running server's HTTP API, as a list of steps the seed alone decides (upgradeFromReleases.integration.test.ts).
//
// The steps are plain data and name things by the order they were made in, never by an id a server gave: the list IS the trace of a red run (the way of #3490:
// written to a file, replayed without the generator). Every step must be accepted: a refusal is a mistake of the generator or a finding, never skipped.
// Only routes the earlier releases already had are used.
import { expect } from "vitest";
import type { Rng } from "./distSim/rng.js";
import type { Browser } from "./peerProcesses.js";

export type Step =
  | { k: "tag"; name: string; field: string }
  | { k: "note"; title: string; body: string; parent?: number; tag?: number }
  | { k: "task"; title: string; deadline?: string }
  | { k: "edit"; note: number; add: string }
  | { k: "tick"; note: number }
  | { k: "rename"; note: number; title: string }
  | { k: "apply"; note: number; tag: number }
  | { k: "untag"; note: number; tag: number }
  | { k: "attr"; note: number; key: string; value: string | number | boolean }
  | { k: "unattr"; note: number; key: string }
  | { k: "attach"; note: number; salt: string }
  | { k: "move"; note: number; parent: number | null }
  | { k: "trash"; note: number }
  | { k: "restore"; note: number };

/** Which step kinds there are, so a run can tell whether it reached each (the test asserts it). */
export const STEP_KINDS: Step["k"][] = ["tag", "note", "task", "edit", "tick", "rename", "apply", "untag", "attr", "unattr", "attach", "move", "trash", "restore"];

const WORDS = ["筆記", "lecture", "作業", "圖", "δ", "😀", "a b", "`x = 1`", "**重點**", "$e^x$", "> 引用", "| 表 |", "—", "終"];

/** What the generator knows of the workspace its steps make: enough to write only steps that are accepted. */
export type Model = {
  tags: number;
  notes: { alive: boolean; parent: number | null; tags: Set<number>; attrs: Set<string>; open: boolean; titles: string }[];
  serial: number;
};
export const emptyModel = (): Model => ({ tags: 0, notes: [], serial: 0 });

/** `prefix` keeps the names two devices make apart. */
export function generateSteps(rng: Rng, model: Model, count: number, prefix = ""): Step[] {
  const steps: Step[] = [];
  const text = () => Array.from({ length: 1 + rng.int(6) }, () => rng.pick(WORDS)).join(" ");
  const name = (of: string) => `${prefix}${of}${++model.serial}`;
  const body = () => {
    const blocks = [`# ${text()}`, text(), `- [ ] ${name("todo")} ${text()}`, `- ${text()}\n  - ${text()}`, "```\ncode  \n```"];
    const other = model.notes.length ? model.notes[rng.int(model.notes.length)]!.titles : null;
    if (other) blocks.push(`see [[${other}]]`);
    return blocks.filter(() => rng.chance(0.6)).join("\n\n") || text();
  };
  const alive = () => model.notes.map((n, i) => [n, i] as const).filter(([n]) => n.alive);
  const under = (note: number, ancestor: number): boolean => {
    for (let at: number | null = note; at !== null; at = model.notes[at]!.parent) if (at === ancestor) return true;
    return false;
  };
  const makeTag = () => { model.tags++; const field = name("f"); steps.push({ k: "tag", name: name("tag"), field }); };
  const makeNote = () => {
    const live = alive();
    const parent = live.length && rng.chance(0.3) ? rng.pick(live)[1] : undefined;
    const tag = model.tags && rng.chance(0.3) ? rng.int(model.tags) : undefined;
    const title = name("note ");
    const content = body();
    model.notes.push({ alive: true, parent: parent ?? null, tags: new Set(tag === undefined ? [] : [tag]), attrs: new Set(), open: content.includes("- [ ]"), titles: title });
    steps.push({ k: "note", title, body: content, ...(parent === undefined ? {} : { parent }), ...(tag === undefined ? {} : { tag }) });
  };
  if (!model.tags) makeTag();
  if (!alive().length) makeNote();
  while (steps.length < count) {
    const live = alive();
    if (!live.length) { makeNote(); continue; }
    const [note, i] = rng.pick(live);
    switch (rng.pick(STEP_KINDS)) {
      case "tag": makeTag(); break;
      case "note": makeNote(); break;
      case "task": steps.push({ k: "task", title: name("task "), ...(rng.chance(0.5) ? { deadline: `2027-0${1 + rng.int(9)}-1${rng.int(10)}` } : {}) }); break;
      case "edit": steps.push({ k: "edit", note: i, add: `${text()} ${name("v")}` }); break;
      case "tick": if (note.open) { note.open = false; steps.push({ k: "tick", note: i }); } break;
      case "rename": { const title = name("renamed "); note.titles = title; steps.push({ k: "rename", note: i, title }); break; }
      case "apply": { const tag = rng.int(model.tags); if (!note.tags.has(tag)) { note.tags.add(tag); steps.push({ k: "apply", note: i, tag }); } break; }
      case "untag": if (note.tags.size) { const tag = rng.pick([...note.tags]); note.tags.delete(tag); steps.push({ k: "untag", note: i, tag }); } break;
      case "attr": { const key = rng.pick(["course", "分數", "done"]); note.attrs.add(key); steps.push({ k: "attr", note: i, key, value: rng.pick([text(), rng.int(1000), rng.chance(0.5)]) }); break; }
      case "unattr": if (note.attrs.size) { const key = rng.pick([...note.attrs]); note.attrs.delete(key); steps.push({ k: "unattr", note: i, key }); } break;
      case "attach": steps.push({ k: "attach", note: i, salt: name("file") }); break;
      case "move": {
        const targets = live.filter(([, j]) => !under(j, i));
        const parent = targets.length && rng.chance(0.8) ? rng.pick(targets)[1] : null;
        note.parent = parent;
        steps.push({ k: "move", note: i, parent });
        break;
      }
      case "trash":
        // a note with no live child, so one note goes and one comes back
        if (!model.notes.some((n) => n.alive && n.parent === i)) { note.alive = false; steps.push({ k: "trash", note: i }); }
        break;
      case "restore": {
        const gone = model.notes.map((n, j) => [n, j] as const).filter(([n]) => !n.alive && (n.parent === null || model.notes[n.parent]!.alive));
        if (gone.length) { const [n, j] = rng.pick(gone); n.alive = true; steps.push({ k: "restore", note: j }); }
        break;
      }
    }
  }
  // chance alone can leave a run without one of the things the upgrade is checked over: every list ends with a note that has a tag, a property and a
  // file, and a task (what makes a function reference)
  const last = model.notes.length;
  const tag = rng.int(model.tags);
  model.notes.push({ alive: true, parent: null, tags: new Set([tag]), attrs: new Set(["course"]), open: false, titles: name("note ") });
  steps.push(
    { k: "note", title: model.notes[last]!.titles, body: text() },
    { k: "apply", note: last, tag },
    { k: "attr", note: last, key: "course", value: text() },
    { k: "attach", note: last, salt: name("file") },
    { k: "task", title: name("task ") },
  );
  return steps;
}

/** The ids one server gave, in the order the steps made them. */
export type Ids = { notes: string[]; tags: string[] };

const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

export async function applySteps(who: Browser, steps: Step[], ids: Ids): Promise<void> {
  for (const [at, step] of steps.entries()) {
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await who.call(path, { method, ...(body === undefined ? {} : { body }) });
      expect(res.status, `step ${at} ${JSON.stringify(step)}: ${method} ${path} → ${res.text.slice(0, 500)}`).toBeLessThan(300);
      return res.json;
    };
    const note = "note" in step && typeof step.note === "number" ? ids.notes[step.note]! : "";
    const bodyOf = async () => (await call("GET", `/api/nodes/${note}`)).markdown as string;
    switch (step.k) {
      case "tag": {
        const tag = await call("POST", "/api/tags", { name: step.name });
        ids.tags.push(tag.id);
        await call("PATCH", `/api/tags/${tag.id}/schema`, { fields: [{ name: step.field, type: "text" }] });
        break;
      }
      case "note": {
        const made = await call("POST", "/api/nodes", {
          title: step.title, markdown: step.body,
          ...(step.parent === undefined ? {} : { parent_id: ids.notes[step.parent] }),
          ...(step.tag === undefined ? {} : { tag_ids: [ids.tags[step.tag]] }),
        });
        ids.notes.push(made.id ?? made.node.id);
        break;
      }
      case "task": await call("POST", "/api/tasks", { title: step.title, ...(step.deadline ? { deadline: step.deadline } : {}) }); break;
      case "edit": await call("PATCH", `/api/nodes/${note}`, { markdown: `${await bodyOf()}\n\n${step.add}` }); break;
      case "tick": await call("PATCH", `/api/nodes/${note}`, { markdown: (await bodyOf()).replace("- [ ]", "- [x]") }); break;
      case "rename": await call("PATCH", `/api/nodes/${note}`, { title: step.title }); break;
      case "apply": await call("PUT", `/api/nodes/${note}/tags/${ids.tags[step.tag]}`, {}); break;
      case "untag": await call("DELETE", `/api/nodes/${note}/tags/${ids.tags[step.tag]}`); break;
      case "attr": await call("PUT", `/api/nodes/${note}/attributes/${encodeURIComponent(step.key)}`, { value: step.value }); break;
      case "unattr": await call("DELETE", `/api/nodes/${note}/attributes/${encodeURIComponent(step.key)}`); break;
      case "attach": {
        // bytes after the image's end: a different file each time, still a PNG by its first bytes
        const file = await who.upload("/api/media", `${step.salt}.png`, Buffer.concat([PNG_1X1, Buffer.from(step.salt)]));
        expect(file.status, `step ${at} upload → ${file.text}`).toBeLessThan(300);
        await call("PATCH", `/api/nodes/${note}`, { markdown: `${await bodyOf()}\n\n![${step.salt}](${file.json.url})` });
        break;
      }
      case "move": await call("PATCH", `/api/nodes/${note}`, { parent_id: step.parent === null ? null : ids.notes[step.parent] }); break;
      case "trash": await call("DELETE", `/api/nodes/${note}`); break;
      case "restore": await call("POST", `/api/nodes/${note}/undelete`); break;
    }
  }
}
