// The local edition's own screens never write "瀏覽器" / "browser" / 「試用版」 into a sentence by hand: where the notes are
// comes from lib/localOnlyStatus.ts (thisPlace / thisPlaceFor), because the same screens run inside the Android app.
// The scan reads the code lines of the files below (comments are free). The list of allowed files only shrinks.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "../..");
const FILES = [
  "browserApp/BrowserAppShell.tsx", "browserApp/StartChoice.tsx", "browserApp/startingText.ts", "browserApp/TrialNotice.tsx",
  "browserApp/TrialHelp.tsx", "browserApp/TemporaryNotice.tsx", "browserApp/BringNotes.tsx", "browserApp/BringEntry.tsx",
  "lib/browserAppDiagnostics.ts", "appShell/head.ts",
];
// ratchet:list local-edition-wording-allowed
const ALLOWED: string[] = [];

const WORDS = /瀏覽器|試用版|[Bb]rowser (?:version|trial)|this browser|your browser|[Tt]rial version|[Tt]he trial|[Aa] trial|Trial:/;
// "browser" as part of a name (BrowserAppShell, browserApp/, eraseBrowserCopy, "browser-app" class names) is code, not a sentence.
/** Code lines that hold a sentence naming the browser or the trial. Comment lines and import lines are skipped. */
export function handWrittenPlaceLines(source: string): string[] {
  const hits: string[] = [];
  let inBlock = false;
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (inBlock) { if (line.includes("*/")) inBlock = false; continue; }
    if (line.startsWith("/*")) { if (!line.includes("*/")) inBlock = true; continue; }
    if (line.startsWith("//") || line.startsWith("*") || line.startsWith("import ")) continue;
    const code = line.replace(/\s\/\/.*$/, "");
    if (WORDS.test(code)) hits.push(code);
  }
  return hits;
}

describe("local edition wording", () => {
  it("no screen of the local edition names the browser or the trial by hand", () => {
    const found = FILES.filter((f) => !ALLOWED.includes(f)).flatMap((f) => handWrittenPlaceLines(readFileSync(join(SRC, f), "utf8")).map((l) => `${f}: ${l}`));
    expect(found, "改用 lib/localOnlyStatus.ts 的 thisPlace()／thisPlaceFor()；「試用版」改叫「本機版」").toEqual([]);
  });

  it("negative control: the scan does catch a hand-written sentence and ignores comments", () => {
    const source = ["// 這個瀏覽器 in a comment", "const a = t(\"Saved in this browser\");", "const b = \"試用版打不開\";", "const c = thisPlace();"].join("\n");
    expect(handWrittenPlaceLines(source)).toHaveLength(2);
  });
});
