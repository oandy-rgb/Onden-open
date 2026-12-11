// @vitest-environment node
// Guard: a task carried to the calendar (a 待辦 row, a 「這天要做」 row → an hour, a day's column, a month cell) is
// lib/taskDrag's — one drag type, one finger hold, one drop zone answering where it would land (the card beside the
// pointer). The week board used to carry its own finger drag next to the timeline's mouse drop; they disagreed.
import { describe, expect, it } from "vitest";
import { entryHint } from "../../../../../scripts/entrypointsCatalog.mjs";
import { findUses, sourceFiles } from "./sources";

const files = [...sourceFiles("components"), ...sourceFiles("hooks"), ...sourceFiles("lib"), ...sourceFiles("modules"), ...sourceFiles("pages")];

describe("carrying a task to the calendar is lib/taskDrag's", () => {
  it("only lib/taskDrag names the task drag type or reads a task id out of the drag data", () => {
    expect(findUses(files, /text\/x-onden-task|TASK_DRAG_TYPE/, ["lib/taskDrag.ts"]), entryHint("task-drag")).toEqual([]);
  });
  it("only components/ui draws the card beside the pointer (DragTag)", () => {
    expect(findUses(files, /\bui-drag-tag\b/, ["components/ui/DragTag.tsx", "components/ui/ui.css"]), entryHint("task-drag")).toEqual([]);
  });
});
