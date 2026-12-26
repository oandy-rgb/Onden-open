import { describe, it, expect, afterEach, beforeAll } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requestFailureMessage, writeFailureMessage } from "../lib/data/writeErrors";
import { setLocalePref } from "../lib/i18n";
import { SERVER_ERROR_MESSAGES, ensureSentenceWording, ensureWordingFor, serverErrorMessage } from "../lib/serverErrors";
import { lateCodeMessage } from "../lib/serverSentences";
import { ApiError } from "../lib/api";
import { ZH_TW as zh } from "../lib/i18n.zh-TW";

// The late table's own entries, read from its source (it is not exported: only lateCodeMessage is).
const LATE_SERVER_ERROR_MESSAGES: Record<string, string> = (() => {
  const text = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../lib/serverSentences.ts"), "utf8");
  const body = text.split("const LATE_SERVER_ERROR_MESSAGES")[1]!.split("\n};")[0]!;
  return Object.fromEntries([...body.matchAll(/^ {2}([a-z0-9_]+): ("(?:[^"\\]|\\.)*"),$/gm)].map((m) => [m[1]!, JSON.parse(m[2]!) as string]));
})();


// ── Which codes the backend sends ───────────────────────────────────────────
// The codes are the literals in `error: "<code>"` response bodies and the snake_case arguments of the backend's refusals, which apiOnError (httpError.ts) answers as `error`. A refusal is
// found by what it IS, not by what it is called: any class that extends StatusError or CodedStatusError (through any number of levels; statusError.ts), and the `super(status, "<code>", …)` call
// of its constructor. (The first version matched a class NAME ending in Error or Refusal; SessionRefused did not match, and six codes had no sentence and nothing said so.) The suffix match is
// kept as well: a class named like a refusal that does not extend the base is still read, and `new XxxError("some_code")` calls stay covered.
const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), "../../../backend/src");
function backendFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" || name === "vendor" ? [] : backendFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}
type Source = { where: string; text: string };
const backendSources = (): Source[] => backendFiles(BACKEND).map((file) => ({ where: relative(BACKEND, file), text: readFileSync(file, "utf8") }));
/** The names of the classes that are refusals with a status: the two bases and every class that extends one of them. */
function refusalClasses(sources: Source[] = backendSources()): string[] {
  const parents = new Map<string, string>();
  for (const { text } of sources) for (const m of text.matchAll(/\bclass (\w+) extends (\w+)/g)) parents.set(m[1]!, m[2]!);
  const found = new Set(["StatusError", "CodedStatusError"]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, base] of parents) if (!found.has(name) && found.has(base)) { found.add(name); grew = true; }
  }
  return [...found];
}
function codesTheBackendSends(sources: Source[] = backendSources()): Map<string, string> {
  const refusals = refusalClasses(sources);
  const isRefusal = (name: string) => refusals.includes(name) || /(?:Error|Refusal)$/.test(name); // by what it is, or by the suffix the scan always had
  const snake = (text: string) => [...text.matchAll(/"([a-z][a-z0-9]*(?:_[a-z0-9]+)+)"/g)].map((c) => c[1]!);
  const sent = new Map<string, string>();
  // helpers that make a refusal: `const refuse = (code, message) => new FreshProofRefused(403, code, message)`. A call of one is a code in the file that defines it, and in a file that
  // imports it (only an `export`ed helper can be imported): a same-named function elsewhere (`refuse(op, "reason")` in a merge rule) is not a refusal.
  const makerPattern = /(export\s+)?\b(?:const|function)\s+(\w+)\s*=?\s*\([^)]*\)\s*(?::\s*[\w<>|\s]+?)?\s*(?:=>)?\s*\{?\s*(?:return\s+|throw\s+)?new\s+(\w+)\(/g;
  const exported = new Set<string>();
  const localHelpers = new Map<string, Set<string>>();
  for (const { text, where } of sources) {
    for (const m of text.matchAll(makerPattern)) {
      if (!isRefusal(m[3]!)) continue;
      (localHelpers.get(where) ?? localHelpers.set(where, new Set()).get(where)!).add(m[2]!);
      if (m[1]) exported.add(m[2]!);
    }
  }
  for (const { text, where } of sources) {
    const helpers = new Set([...(localHelpers.get(where) ?? []), ...exported]);
    for (const m of text.matchAll(/\berror:\s*"([a-z][a-z0-9_]*)"/g)) sent.set(m[1]!, where);
    // a restore refusal (services/restoreContract.ts RestoreError: `| { code: "<code>"; status: …`): the restore routes answer its code as `error`
    for (const m of text.matchAll(/\{\s*code:\s*"([a-z][a-z0-9_]*)";\s*status:/g)) sent.set(m[1]!, where);
    // `new <a refusal>(…)` (the arguments are looked AHEAD at, so an earlier `new Set(…)` on the same line does not swallow them)
    for (const m of text.matchAll(/new ([A-Z]\w*)\((?=([^;]{0,400}))/g)) {
      if (!isRefusal(m[1]!)) continue;
      for (const code of snake(m[2]!)) sent.set(code, where);
    }
    // a call of a helper that makes one: `const refuse = (code, message) => new FreshProofRefused(403, code, message)`, then `refuse("fresh_proof_used", …)` (the code is the literal given to it)
    for (const m of text.matchAll(/\b(\w+)\((?=([^;]{0,300}))/g)) if (helpers.has(m[1]!)) for (const code of snake(m[2]!)) sent.set(code, where);
    // a refusal class that fixes its own code: `class Xxx extends CodedStatusError { constructor() { super(403, "code", …) } }`
    for (const m of text.matchAll(/\bclass (\w+) extends (\w+)[^{]*\{([\s\S]{0,600}?)\n\}/g)) {
      if (!refusals.includes(m[2]!) && !refusals.includes(m[1]!)) continue;
      for (const call of m[3]!.matchAll(/\bsuper\((?=([^;]{0,300}))/g)) for (const code of snake(call[1]!)) sent.set(code, where);
    }
  }
  return sent;
}

afterEach(() => setLocalePref("en"));
// The rarer codes' wording loads on use (readErrorBody does this before an ApiError is built).
beforeAll(() => ensureSentenceWording(JSON.stringify({ error: "owner_only" })));

describe("server error messages", () => {
  it("every error code the backend sends has a message (D115)", () => {
    expect(codesTheBackendSends().size).toBeGreaterThan(50); // the scan still finds the codes
    const missing = [...codesTheBackendSends()].filter(([code]) => !SERVER_ERROR_MESSAGES[code] && !LATE_SERVER_ERROR_MESSAGES[code]).map(([code, where]) => `${code} (${where})`);
    expect(missing).toEqual([]);
  });

  it("the scan finds a code by what it IS (the value given as the code of a refusal), whatever its class is called", () => {
    // SessionRefused, FreshProofRefused and BundleOwnerOnly extend CodedStatusError without ending in Error or Refusal: the name-suffix scan this replaces never saw their codes.
    const codes = codesTheBackendSends();
    for (const code of ["session_limit_reached", "body_too_large", "fresh_proof_used", "bundle_owner_only"]) expect(codes.has(code), code).toBe(true);
    // a restore refusal is a member of the RestoreError union, not a class: the codes the restore routes answer with are read from it
    for (const code of ["imported_history", "made_elsewhere", "pdf_became_pages"]) expect(codes.get(code), code).toBe("services/restoreContract.ts");
    // a refusal class is any class that extends StatusError or CodedStatusError, through any number of levels
    expect(refusalClasses()).toEqual(expect.arrayContaining(["StatusError", "CodedStatusError", "SessionRefused", "BundleOwnerOnly"]));
  });

  it("self-test: given made-up source with a code that has no sentence, the scan reports it (and a code with a sentence is found too)", () => {
    const fake: Source[] = [{ where: "fake/thing.ts", text: [
      "class ThingRefused extends CodedStatusError {}",
      "class DeepRefused extends ThingRefused {}",
      "const refuseIt = (code: string, message: string) => new DeepRefused(409, code, message);",
      "export function a() { throw new ThingRefused(400, \"zz_made_up_one\", \"x\"); }",
      "export function b() { throw refuseIt(\"zz_made_up_two\", \"y\"); }",
      "export function c() { const s = new Set(1); throw new ThingRefused(400, \"zz_made_up_three\", \"z\"); }",
    ].join("\n") }];
    const found = codesTheBackendSends(fake);
    expect([...found.keys()].sort()).toEqual(["zz_made_up_one", "zz_made_up_three", "zz_made_up_two"]);
    const missing = [...found].filter(([code]) => !SERVER_ERROR_MESSAGES[code] && !LATE_SERVER_ERROR_MESSAGES[code]).map(([code]) => code);
    expect(missing.sort()).toEqual(["zz_made_up_one", "zz_made_up_three", "zz_made_up_two"]); // red: none has a sentence
  });

  it("the late table is found, and lateCodeMessage words each of its codes", () => {
    expect(Object.keys(LATE_SERVER_ERROR_MESSAGES).length).toBeGreaterThan(150);
    for (const [code, text] of Object.entries(LATE_SERVER_ERROR_MESSAGES)) expect(lateCodeMessage(code)).toBe(text);
  });

  it("a code is worded in one table only", () => {
    expect(Object.keys(LATE_SERVER_ERROR_MESSAGES).filter((code) => code in SERVER_ERROR_MESSAGES)).toEqual([]);
  });

  it("a read and a write show the same words for a code (D115)", () => {
    const bodies = [
      [401, { error: "account_changed" }], [403, { error: "owner_only" }],
      [409, { error: "tag_name_conflict" }], [409, { error: "system_space" }],
      [409, { error: "parent_in_other_space" }], [409, { error: "live_descendant" }],
    ] as const;
    for (const locale of ["en", "zh-TW"] as const) {
      setLocalePref(locale);
      for (const [status, body] of bodies) {
        const error = new ApiError(status, JSON.stringify(body));
        expect(error.message).toBe(serverErrorMessage(body.error, undefined));
        expect(writeFailureMessage(error)).toBe(error.message);
      }
    }
    setLocalePref("zh-TW");
    expect(new ApiError(409, JSON.stringify({ error: "system_space", detail: "the system space has no members to manage" })).message)
      .toBe("系統空間沒有成員可以管理。");
    // A changed account recovers by signing back in (its queued writes replay
    // only as that account); a reload switches the page to the new one.
    expect(writeFailureMessage(new ApiError(401, JSON.stringify({ error: "account_changed" })))).toContain("請登回原本的帳號");
    // A plain expired session and a spine 403 sentence keep the generic words.
    expect(writeFailureMessage(new ApiError(401, JSON.stringify({ error: "unauthorized" })))).toBe("請重新登入，再重試同步或儲存。");
    expect(writeFailureMessage(new ApiError(403, JSON.stringify({ error: "space role denied 'update' on node n1" })))).toBe("你沒有權限這樣做。");
  });

  it("a spine 403 reads as no permission through every reader, not the generic server error", () => {
    setLocalePref("zh-TW");
    const denied = new ApiError(403, JSON.stringify({ error: "space role denied 'merge' on node n1" }));
    expect(denied.message).toBe("你沒有權限這樣做。");
    expect(requestFailureMessage(denied, "合併失敗")).toBe("你沒有權限這樣做。");
    expect(requestFailureMessage(new ApiError(403, "<html>proxy</html>"), "合併失敗")).toBe("你沒有權限這樣做。");
    // Allowed side: a 500 still says the server went wrong.
    expect(requestFailureMessage(new ApiError(500, JSON.stringify({ error: "boom" })), "合併失敗")).toBe("伺服器發生錯誤。");
  });

  it("every known code has zh-TW wording", () => {
    const missing = [...Object.values(SERVER_ERROR_MESSAGES), ...Object.values(LATE_SERVER_ERROR_MESSAGES)].filter((text) => !(text in zh));
    expect(missing).toEqual([]);
  });

  it("reads a reworded server sentence in the user's language through its code", () => {
    setLocalePref("zh-TW");
    expect(serverErrorMessage("owner_only", "a brand-new English sentence the dictionary never saw")).toBe("只有工作區擁有者可以這樣做。");
    expect(new ApiError(403, JSON.stringify({ error: "module_not_imported", module: "rss" })).message).toBe("這個工作區關閉了這項功能。");
  });

  it("treats any '<thing> not found' as not found", () => {
    setLocalePref("zh-TW");
    expect(serverErrorMessage("node not found", undefined)).toBe("找不到這篇筆記");
    expect(serverErrorMessage("widget not found", undefined)).toBe("它已經不存在，或你沒有權限看到。");
  });

  it("a reserved-tag refusal reads in zh-TW through its code (T1)", () => {
    setLocalePref("zh-TW");
    const body = JSON.stringify({ error: "reserved_tag", detail: "#task is a system tag and cannot be deleted" });
    expect(new ApiError(409, body).message).toBe("系統標籤：可以改名，但不能合併或刪除。");
  });

  it("each focus refusal shows its own sentence in both languages", () => {
    const words = {
      focus_running: ["A focus session is already running. End it first.", "已經有一段專注在進行，請先結束它。"],
      focus_too_long: ["A focus session can't be longer than 24 hours.", "一段專注不能超過 24 小時。"],
      focus_in_future: ["A focus session can't be in the future.", "專注的時間不能在未來。"],
      focus_ends_before_it_starts: ["A focus session can't end before it starts.", "專注的結束時間不能早於開始時間。"],
    } as const;
    for (const [locale, i] of [["en", 0], ["zh-TW", 1]] as const) {
      setLocalePref(locale);
      for (const [code, text] of Object.entries(words)) {
        expect(new ApiError(code === "focus_running" ? 409 : 400, JSON.stringify({ error: code })).message).toBe(text[i]);
      }
    }
  });

  it("never shows a raw body, an unmapped code or a proxy page", () => {
    setLocalePref("zh-TW");
    const generic = "伺服器發生錯誤。";
    expect(new ApiError(500, JSON.stringify({ message: "upstream timeout" })).message).toBe(generic);
    expect(new ApiError(502, "<html>Bad Gateway</html>").message).toBe(generic);
    expect(new ApiError(400, JSON.stringify({ error: "some_new_internal_code" })).message).toBe(generic);
  });

  it("English words a refusal by the same rule as Chinese: an unregistered detail is never shown", () => {
    for (const locale of ["en", "zh-TW"] as const) {
      setLocalePref(locale);
      for (const code of ["peer_already_joined", "owner_only"]) {
        expect(new ApiError(409, JSON.stringify({ error: code, detail: "RAW server words" })).message, `${locale} ${code}`).toBe(serverErrorMessage(code, undefined));
      }
      expect(serverErrorMessage("some_new_code", "RAW server words"), locale).toBe(serverErrorMessage("internal", undefined));
    }
  });

  it("a '<thing> not found' refusal reads in plain English, not as the server wrote it", () => {
    expect(serverErrorMessage("widget not found", undefined)).toBe("It no longer exists, or you can't see it.");
  });

  // The details that say more than their code does: each keeps a sentence of its own.
  const DETAILS: ReadonlyArray<readonly [string, string, string, string]> = [
    ["irreversible", "purge events are irreversible from PG; check external backups", "Deleting for good can't be undone here. Restore it from an outside backup.", "永久刪除無法復原，請從外部備份還原"],
    ["external", "event has external side effects (git/github backup); restore from backup target instead", "This change already reached your git/GitHub backup, so it can't be undone here. Restore it from the backup.", "這項變更已影響外部備份（git/GitHub），請從備份處還原"],
    ["target_gone", "node is currently soft-deleted; restore the node first", "This note is deleted. Restore it first, then undo.", "這篇筆記目前已刪除，請先還原筆記"],
    ["target_gone", "node is currently soft-deleted", "This note is deleted now.", "這篇筆記目前已刪除"],
    ["target_gone", "node gone", "The note no longer exists.", "筆記已不存在"],
    ["target_gone", "node row no longer exists", "The note no longer exists.", "筆記已不存在"],
    ["target_gone", "node row no longer exists (possibly purged)", "The note no longer exists. It may have been deleted for good.", "筆記已不存在（可能已永久刪除）"],
    ["target_gone", "source node no longer exists", "The source note no longer exists.", "來源筆記已不存在"],
    ["target_gone", "tag no longer exists", "The tag no longer exists.", "標籤已不存在"],
    ["target_gone", "tag schema no longer exists", "The tag's settings no longer exist.", "標籤設定已不存在"],
    ["target_gone", "the previous parent no longer exists", "The note it was under before no longer exists.", "原本的上層筆記已不存在"],
    ["history_incomplete", "historical body cannot be reconstructed", "The earlier text can't be rebuilt.", "無法重建當時的內容"],
    ["history_incomplete", "historical body snapshot is unavailable", "The earlier text is missing from history.", "找不到當時的內容快照"],
    ["history_incomplete", "historical title is unavailable", "The earlier title is missing from history.", "找不到當時的標題"],
    ["history_incomplete", "tag membership event is missing a valid tag id", "This tag record doesn't say which tag it was.", "這筆標籤紀錄缺少有效的標籤"],
    ["history_incomplete", "tag membership history cannot identify the state this event changed", "The tag history is too incomplete to tell what was there before.", "標籤歷史不足，無法判斷這次變更前的狀態"],
    ["already_in_state", "this event was already restored", "This change was already undone.", "這項變更已經復原過了"],
    ["already_in_state", "this attribute change is already restored or changed no state", "This field change is already undone, or changed nothing.", "這項欄位變更已經復原，或沒有實際改變"],
    ["already_in_state", "these tag fields are already restored", "These tag fields are already restored.", "這些標籤欄位已經復原過了"],
    ["already_in_state", "tag membership already matches the inverse", "The tags are already back the way they were.", "標籤狀態已經是復原後的樣子"],
    ["unsupported", "restore-as-new is only available for node updates", "Only a change to a note's content can be restored as a new note.", "只有筆記內容的變更可以另存為新筆記"],
    ["unsupported", "a note's source is set when the note is made", "A note's source can only be chosen when the note is made.", "筆記的來源只能在建立時決定。"],
    ["unsupported", "initial tag schema creation cannot be reversed", "The first set-up of a tag's fields can't be undone.", "無法復原標籤設定的初次建立"],
    ["state_conflict", "tag membership changed after this event; restore the later change first", "The tags changed again afterwards. Undo the later change first.", "這次變更之後標籤又有變動，請先復原較新的變更"],
    ["state_conflict", "another tag now has this name; rename one of them first", "Another tag has this name now. Rename one of them first, then undo.", "現在有另一個同名的標籤。請先把其中一個改名，再復原。"],
    ["state_conflict", "restoring the previous parent would create a cycle", "Undoing this would put the note under one of its own sub-notes. Move that sub-note out first, then undo.", "復原會把筆記放到自己的子筆記底下。請先把那個子筆記移出來，再復原。"],
    ["state_conflict", "the previous parent is now in another space; move the note to that space first", "The note it was under before is in another space now. Move this note to that space first.", "原本的上層筆記現在在另一個空間。請先把這則筆記移到那個空間。"],
    ["state_conflict", "the previous parent cannot hold it now", "The place it was in before can't hold it any more. Move it where you want it by hand.", "原本的上層現在放不下它。請自己把它移到要放的地方。"],
    ["state_conflict", "a tag with this name is now under the previous parent; rename one first", "A tag with this name is now where it was before. Rename one of them first, then undo.", "原本的位置現在有同名的標籤。請先把其中一個改名，再復原。"],
    ["state_conflict", "a tag already gives this field", "A tag above now has a field with the same name. Rename one of the fields first, then undo.", "上層標籤現在有同名的欄位。請先把其中一個欄位改名，再復原。"],
    ["state_conflict", "restoring this would make tags extend each other", "Undoing this would make tags extend each other. Change what the other tag extends first.", "復原會讓標籤互相繼承。請先改掉另一個標籤的繼承設定。"],
    ["state_conflict", "tag functions are managed as function references now; add or remove the function instead of undoing this change", "This change can't be undone. Add or remove the function on the tag instead.", "這項變更不能復原。請直接在標籤上加入或移除功能。"],
    ["state_conflict", "restoring this would bring back a field that is not valid", "Undoing this would bring back a field setting that isn't valid. Edit the tag's fields by hand instead.", "復原會帶回無效的欄位設定。請直接修改標籤的欄位。"],
    ["state_conflict", "the previous tag name is not a valid tag name any more; rename the tag instead", "The old name isn't allowed for a tag any more. Rename the tag instead.", "舊名稱現在不能用來當標籤名。請直接把標籤改名。"],
    ["state_conflict", "the previous tag name or slug is now used by another live node", "Something else uses the old name now. Rename one of them first, then undo.", "舊名稱現在被別的項目用了。請先把其中一個改名，再復原。"],
    ["state_conflict", "the restore is still running: undo it once it has finished", "The restore is still running. Undo it after it has finished.", "還原還在進行中，請等它完成後再復原。"],
    ["state_conflict", "restored notes are still here: undo the restore together with the changes it caused", "The restored notes are still here. Undo the restore together with the changes it caused.", "還原的筆記還在。請把這次還原和它造成的變更一起復原。"],
    ["not_found", "no effect awaiting approval with that id", "That action is no longer waiting for approval.", "找不到等待核准的動作"],
    ["not_found", "no unreviewed agent events in that chain", "There are no AI changes left to review in this group.", "這一組沒有待審查的 AI 變更"],
    ["not_found", "no reviewable agent event with that id", "There is no AI change here to review.", "找不到可審查的 AI 變更"],
    ["already_decided", "effect already approved or rejected", "This action was already approved or rejected.", "這項動作已經核准或拒絕"],
    ["already_reviewed", "event already approved or rejected", "This change was already approved or rejected.", "這項變更已經核准或拒絕"],
    ["owner_only", "permission administration is reserved to the workspace owner", "Only the workspace owner can manage permissions.", "只有工作區擁有者可以管理權限"],
    ["owner_only", "the actor roster is reserved to the workspace owner", "Only the workspace owner can see the member list.", "只有工作區擁有者可以查看成員名單"],
    ["forbidden", "a delegated token cannot approve or reject agent changes", "A delegated access key can't approve or reject AI changes.", "委派的存取金鑰不能核准或拒絕 AI 的變更"],
    ["bad_request", "malformed JSON body", "The request couldn't be read.", "請求內容格式錯誤"],
    ["parent_not_found", "The parent tag does not exist.", "The parent tag does not exist.", "上層標籤不存在。"],
    ["invalid_runner", "handle: lower case letters, digits, _ or -, 1–32 characters, not a reserved word", "An @name can use only lowercase letters, digits, _ and -, up to 32 characters, and can't be a reserved word.", "@名稱只能用小寫英文字母、數字、_ 和 -，最多 32 個字元，也不能用保留字。"],
    ["invalid_runner", "the name must be 1–80 characters", "The name must be 1 to 80 characters long.", "名稱要有 1 到 80 個字元。"],
    ["invalid_credential", "the label must be 1–80 characters", "The name must be 1 to 80 characters long.", "名稱要有 1 到 80 個字元。"],
    ["invalid_runner", "limits must be positive integers", "Limits must be whole numbers above 0.", "上限要是大於 0 的整數。"],
  ];
  // What the server sends around a registered sentence: a cascade's wrapper, and sentences that end in a changing part.
  const WRAPPED: ReadonlyArray<readonly [string, string, string]> = [
    ["target_gone", "cascade event 41: node gone", "node gone"],
    ["state_conflict", "cascade event 7: restoring the previous parent would create a cycle", "restoring the previous parent would create a cycle"],
    ["state_conflict", "3 restored notes are still here: undo the restore together with the changes it caused", "restored notes are still here: undo the restore together with the changes it caused"],
    ["state_conflict", "the previous parent cannot hold it now: a tag's parent must be a tag", "the previous parent cannot hold it now"],
    ["state_conflict", "restoring this would bring back a field that is not valid: field 1: no name", "restoring this would bring back a field that is not valid"],
    ["state_conflict", '#課程 already gives the field "學分" to #必修', "a tag already gives this field"],
  ];

  // The sentences that are not a literal of their own in the backend (a changing part comes first, or the text is built).
  const BUILT = ["a tag already gives this field", "restored notes are still here: undo the restore together with the changes it caused"];

  const said = async (code: string, detail: string) => {
    const body = JSON.stringify({ error: code, detail });
    await ensureSentenceWording(body);
    return new ApiError(409, body).message;
  };

  it.each(DETAILS)("%s keeps what its detail adds, in both languages: %s", async (code, detail, english, chinese) => {
    expect(codesTheBackendSends().has(code), code).toBe(true);
    if (!BUILT.includes(detail)) expect(backendSources().some((source) => source.text.includes(detail)), "the backend still sends this sentence").toBe(true);
    for (const [locale, words] of [["en", english], ["zh-TW", chinese]] as const) {
      setLocalePref(locale);
      expect(await said(code, detail)).toBe(words);
    }
  });

  it.each(WRAPPED)("%s reads through what is wrapped around the sentence: %s", async (code, sent, sentence) => {
    for (const locale of ["en", "zh-TW"] as const) {
      setLocalePref(locale);
      expect(await said(code, sent)).toBe(await said(code, sentence));
      expect(await said(code, sent)).not.toBe(serverErrorMessage(code, undefined));
    }
  });

  it("the detail table is the one place a detail is registered: a dictionary key of the server's own words does not count", async () => {
    setLocalePref("zh-TW");
    expect(zh["node not found"]).toBeTruthy(); // worded as a sentence-code, not registered as a detail
    expect(await said("owner_only", "node not found")).toBe(serverErrorMessage("owner_only", undefined));
  });

  it("every sentence of the detail table has zh-TW wording", () => {
    const text = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../lib/serverSentences.ts"), "utf8");
    const body = text.split("const SERVER_DETAIL_MESSAGES")[1]!.split("\n};")[0]!;
    const sentences = [...body.matchAll(/: ("(?:[^"\\]|\\.)*"),$/gm)].map((m) => JSON.parse(m[1]!) as string);
    expect(sentences.length).toBeGreaterThan(40);
    expect(sentences.filter((sentence) => !(sentence in zh))).toEqual([]);
  });

  it("M8: every refusal code of an undo has its own words, not the generic server error", () => {
    const codes = ["patch_conflict", "state_conflict", "already_in_state", "target_gone", "irreversible", "external", "unsupported", "history_incomplete", "imported_history", "reserved_tag"];
    const generic = serverErrorMessage("internal", undefined);
    for (const locale of ["en", "zh-TW"] as const) {
      setLocalePref(locale);
      for (const code of codes) expect(serverErrorMessage(code, undefined), `${locale} ${code}`).not.toBe(generic);
    }
  });

  // The browser app after a damage check (backend browser/integrityWatch.ts damageRefusal): "Start over" deletes the copy kept in the
  // browser, so only the refusal for "that copy is damaged too" may send someone there; the other one says to reload.
  it("a refused restore after damage says start over only when the kept copy is damaged too", async () => {
    await ensureWordingFor("browser_copy_damaged_reload");
    setLocalePref("zh-TW");
    const reload = serverErrorMessage("browser_copy_damaged_reload", undefined);
    expect(reload).toContain("重新載入");
    expect(reload).not.toContain("重新開始");
    expect(serverErrorMessage("browser_copy_damaged", undefined)).toContain("重新開始");
    setLocalePref("en");
    expect(serverErrorMessage("browser_copy_damaged_reload", undefined)).not.toMatch(/start over/i);
  });
});
