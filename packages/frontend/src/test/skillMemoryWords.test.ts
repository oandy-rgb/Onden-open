// `{{skill}}` counts as the 「當成技能」 switch, and `{{` offers the words only while their module is on.
import { describe, expect, it, vi } from "vitest";

const editText = vi.hoisted(() => vi.fn());
const remove = vi.hoisted(() => vi.fn());
vi.mock("../lib/data", async (original) => ({ ...await original<typeof import("../lib/data")>(), drafts: { editText }, tagWriter: { remove, apply: vi.fn() } }));

import type { ContentNode, Tag } from "../lib/api";
import { noteSwitchOn, setNoteSwitch } from "../lib/noteSwitch";
import { typedFunctions } from "../lib/tagFunctions";

const node = (markdown: string) => ({ id: "n1", markdown, node_type: "content", tags: [] }) as unknown as ContentNode;

describe("{{skill}} and the switch", () => {
  it("is on by the word alone, not by the word in code", () => {
    expect(noteSwitchOn(node("步驟 {{skill}}"), "skills", [] as Tag[])).toBe(true);
    expect(noteSwitchOn(node("`{{skill}}`"), "skills", [])).toBe(false);
    expect(noteSwitchOn(node("步驟 {{skill}}"), "review", [])).toBe(false);
  });

  it("switched off, takes the word out of the text", async () => {
    let body = "步驟 {{skill}}\n";
    editText.mockImplementation(async (_id: string, change: (text: string) => string) => { body = change(body); return "applied"; });
    expect(await setNoteSwitch(node(body), "skills", false, [])).toBe(true);
    expect(body).toBe("步驟\n");
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("the {{ menu", () => {
  const words = (on: string[]) => typedFunctions({ tasks: { words: ["task"], on: true } }, (id) => on.includes(id)).map((row) => row.__fn);

  it("offers skill and memory only while their modules are on", () => {
    expect(words(["ai", "skills"])).toEqual(["task", "skill", "memory"]);
    expect(words([])).toEqual(["task"]);
  });
});
