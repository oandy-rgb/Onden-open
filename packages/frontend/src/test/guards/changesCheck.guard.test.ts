// `npm run changes:check` (scripts/changes.mjs): touching code users can see needs a changes/*.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkChanges, isUserFacingSource, skipRequested } from "../../../../../scripts/changesLib.mjs";

const mod = (path: string) => ({ status: "M", path });

describe("checkChanges", () => {
  it("asks for a changes/ file when frontend or site code changed without one", () => {
    const r = checkChanges([mod("packages/frontend/src/components/DeviceNotices.tsx")]);
    expect(r.ok).toBe(false);
    expect(r.touched).toEqual(["packages/frontend/src/components/DeviceNotices.tsx"]);
    expect(checkChanges([mod("packages/site/src/index.ts")]).ok).toBe(false);
  });
  it("passes once a new changes/*.md is added (the README does not count)", () => {
    const code = mod("packages/frontend/src/lib/x.ts");
    expect(checkChanges([code, { status: "A", path: "changes/2026-10-29-x.md" }]).ok).toBe(true);
    expect(checkChanges([code, { status: "A", path: "changes/README.md" }]).ok).toBe(false);
    expect(checkChanges([code, mod("changes/2026-10-29-x.md")]).ok).toBe(false);
  });
  it("ignores tests, backend, docs and deleted files", () => {
    for (const path of [
      "packages/frontend/src/test/foo.test.tsx", "packages/frontend/src/lib/foo.test.ts", "packages/frontend/src/test/guards/a.guard.test.ts",
      "packages/backend/src/routes/x.ts", "docs/deploy-log.md", "scripts/changes.mjs",
    ]) expect(isUserFacingSource(path), path).toBe(false);
    expect(checkChanges([{ status: "D", path: "packages/frontend/src/lib/old.ts" }]).ok).toBe(true);
  });
});

describe("skipRequested", () => {
  const body = (text: string) => skipRequested([], { PR_BODY: text });
  it("is the flag, CHANGES_SKIP=1, or a line of the PR text that starts with the phrase", () => {
    expect(skipRequested(["--skip"], {})).toBe(true);
    expect(skipRequested([], { CHANGES_SKIP: "1" })).toBe(true);
    expect(body("只改內部。\n\n不需要更新說明\n")).toBe(true);
    expect(body("測試結果\r\n  不需要更新說明（使用者看不出差別）。守門通過。\r\n")).toBe(true);
    expect(body("加了新功能")).toBe(false);
    expect(skipRequested([], {})).toBe(false);
  });
  it("is not said by a text that only mentions it", () => {
    expect(body("兩張說明都寫「不需要更新說明」的 PR")).toBe(false);
    expect(body("只改內部。不需要更新說明")).toBe(false);
    expect(body("不需要更新說明的判斷改嚴了")).toBe(false);
  });
  it("is not said by an HTML comment, such as the PR template's hint", () => {
    expect(body("<!-- 使用者看得到的改動：加 changes/，或寫\n不需要更新說明\n-->")).toBe(false);
    const template = readFileSync(join(__dirname, "../../../../../.github/pull_request_template.md"), "utf8");
    expect(body(template)).toBe(false);
    expect(body(`${template}\n不需要更新說明\n`)).toBe(true);
  });
});
