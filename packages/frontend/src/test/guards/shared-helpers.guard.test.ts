// @vitest-environment node
// Guard: small jobs that used to be written once per caller stay in their one helper.
// Each block names the helper that owns the job; an exception says why it is one.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { entryHint } from "../../../../../scripts/entrypointsCatalog.mjs";
import { SRC, findUses, sourceFiles } from "./sources";

const files = [...sourceFiles("components"), ...sourceFiles("hooks"), ...sourceFiles("lib"), ...sourceFiles("modules"),
  ...sourceFiles("pages"), ...sourceFiles("settings")];

describe("newest-updated-first order is lib/noteOrder's byUpdatedDesc", () => {
  it("no list compares updated_at by hand", () => {
    expect(findUses(files, /updated_at \?\? ""\)\.localeCompare/, ["lib/noteOrder.ts"]), entryHint("updated-order")).toEqual([]);
  });
});

describe("saving a file to disk is lib/download's downloadBlob", () => {
  it("only downloadBlob sets an <a download> name", () => {
    expect(findUses(files, /\.download\s*=/, [
      "lib/download.ts",
      "hooks/useNodeCreation.ts", // a server URL (the zip export), not a blob
    ]), entryHint("save-file-download")).toEqual([]);
  });
});

describe("hex and SHA-256 are lib/hex's", () => {
  it("no byte-to-hex loop or crypto.subtle.digest outside it", () => {
    expect(findUses(files, /toString\(16\)\.padStart\(2|subtle\.digest/, [
      "lib/hex.ts",
      "lib/ink/hsv.ts", // a colour channel, not bytes
      "modules/importers/excalidraw.ts", // a colour channel, not bytes
      "modules/rss/rssQuote.ts", // percent-escapes one character
    ]), entryHint("hex-sha256")).toEqual([]);
  });
});

describe("clamping a number to 0..1 is lib/ink/color's clamp01", () => {
  it("is defined once", () => {
    expect(findUses(files, /(?:const|function)\s+clamp01\b/, ["lib/ink/color.ts"]), entryHint("clamp01")).toEqual([]);
  });
});

describe("a YYYY-MM month key is lib/localDate's monthId", () => {
  it("nobody pads getMonth() + 1 by hand", () => {
    expect(findUses(files, /(?:getMonth\(\)|month) \+ 1\)\.padStart/, ["lib/localDate.ts"]), entryHint("workspace-today")).toEqual([]);
  });
});

describe("saving when the page goes away is lib/pageHide's onPageHide", () => {
  it("no file pairs pagehide with visibilitychange itself", () => {
    const own = files.filter((file) => {
      const text = readFileSync(file, "utf8");
      return /["']pagehide["']/.test(text) && /visibilityState === ["']hidden["']/.test(text);
    }).map((file) => file.slice(SRC.length + 1));
    expect(own).toEqual(["lib/pageHide.ts"]);
  });
});

describe("the site server's way to the API is lib/siteApi", () => {
  it("only siteApi reads where the API is (and so refuses a redirect for every caller)", () => {
    expect(findUses(files, /SSR_API_URL/, ["lib/siteApi.ts"])).toEqual([]);
  });
});

describe("turning a value and its merge base into a patch is lib/data/patchedBody's", () => {
  it("only patchedBody calls makePatch (docs/architecture/patch-writes.md)", () => {
    expect(findUses(files, /\bmakePatch\(/, ["lib/data/patchedBody.ts"])).toEqual([]);
  });
});

describe("\"this note's edits go first\" is draftActions' settleNoteSaves", () => {
  // Restoring a version and rewriting the body each wrote "flush this note's pending edit, otherwise wait for its save
  // on its way"; they share one function. A delete does not wait: it hands the edits over (sendNoteEditsNow).
  it("nothing else waits on a note's saves (saves.settled) or flushes its pending save by hand", () => {
    const own = readFileSync(`${SRC}/lib/data/draftActions.ts`, "utf8");
    const byHand = own.match(/\?\s*await flushPendingSave\(|:\s*await \(saves\.settled\(/g) ?? [];
    expect(byHand).toEqual([]);
    expect(own.match(/settleNoteSaves\(/g)?.length).toBeGreaterThanOrEqual(3);
  });
});

describe("saying who gains and loses sight of moved notes is components/MovePreviewSummary's", () => {
  // Two move confirmations each listed this their own way, and only one named the notes that move.
  it("no other screen lists the people of a move preview", () => {
    expect(findUses(files, /\b(?:lose|gain|gaining|gainingPeople)\.map\(/, ["components/MovePreviewSummary.tsx"])).toEqual([]);
  });
});

describe("what an autosave's status says on screen is lib/data's useShownSaveStatus", () => {
  // "queued" is how a save ended; only the queue knows whether it still waits.
  it("every file that reads an autosave's status passes it through", () => {
    const own = files.filter((file) => {
      const text = readFileSync(file, "utf8");
      return /createAutosave\(\(status|\.statusOf\(/.test(text) && !/useShownSaveStatus\(/.test(text);
    }).map((file) => file.slice(SRC.length + 1));
    expect(own).toEqual([]);
  });
});
