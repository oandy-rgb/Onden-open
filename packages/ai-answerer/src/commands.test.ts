import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { desktopNotify } from "./notify.mjs";
import { unitText } from "./service.mjs";

const HOSTILE = `https://x.example/";touch pwned;"$(touch pwned)\`touch pwned\``;

describe.skipIf(process.platform === "win32")("programs the answerer starts", () => {
  let dir = "";
  let path: string | undefined;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "answerer-"));
    path = process.env.PATH;
    process.env.PATH = `${dir}:${path}`;
    // Records each argument on its own line, so a shell splitting or running one would show.
    await writeFile(join(dir, "notify-send"), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> "${dir}/notify-send.args"; done\n`);
    await chmod(join(dir, "notify-send"), 0o755);
  });
  afterEach(async () => { process.env.PATH = path; await rm(dir, { recursive: true, force: true }); });

  it("gets text as one argument each, through no shell", async () => {
    await desktopNotify({ title: HOSTILE, body: "$HOME; ls" }, { platform: "linux" });
    expect(await readFile(join(dir, "notify-send.args"), "utf8")).toBe(`--app-name=Onden\n${HOSTILE}\n$HOME; ls\n`);
  });
});

describe("the service file", () => {
  it("a line break in a value stays inside its quoted word, never a new setting", () => {
    const text = unitText({ nodePath: "node", cliPath: "cli", server: "a\nExecStartPre=/bin/evil\r\n[Service]", keyFile: "key" });
    expect(text.split(/\r?\n/).filter((line) => /^Exec|^\[Service/.test(line))).toHaveLength(2);
    expect(text).toContain(String.raw`"a\nExecStartPre=/bin/evil\r\n[Service]"`);
  });
});
