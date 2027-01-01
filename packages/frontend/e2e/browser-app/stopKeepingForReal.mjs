#!/usr/bin/env node
// 「改回連著伺服器」 from end to end, with a real server and the real browser version (helpers/peerRig.mjs): the button in Settings is pressed, nothing asks
// /api/peer/hub/let-go itself. Every case ends by looking at both sides: whether the browser's copy is still there, and whether the server has every word and
// attachment. The server keeps its database in a folder here, so it can be backed up and restored to older data with a new node id, as a restore does.
//   node scripts/build-browser.mjs --peer-test   (repo root), then: node e2e/browser-app/stopKeepingForReal.mjs [--dir dist-browser-peer-test]
// Exit code 1 when a check fails; 2 when the browser cannot start or the build is not the --peer-test one.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clickIntoEditor } from "./helpers/editorFocus.mjs";
import { backendDir, PASSWORD, sleep, startPeerRig, until } from "./helpers/peerRig.mjs";

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const folder = mkdtempSync(join(tmpdir(), "onden-letgo-"));
const centreDir = join(folder, "server"), backupDir = join(folder, "backup");
const rig = await startPeerRig({ centreDir, dir: arg("--dir", "dist-browser-peer-test") });
const { check, phone, hubUrl, faults, fired, cut, device, openTab, make, onCentre } = rig;
const page = () => rig.page;

// ── what each side holds ──────────────────────────────────────────────────────────────────────────────────────────────
const markdownOf = (res) => res.json?.markdown ?? res.json?.node?.markdown ?? null;
/** A note made on the device with words to look for; returns what the server must hold of it. */
const note = async (where, title) => {
  const word = `mark-${randomUUID()}`;
  const markdown = `${title}\n\n${word}`;
  const res = where === "server" ? await phone.call("/api/nodes", { method: "POST", body: { title, markdown } }) : await device("/api/nodes", { method: "POST", body: { title, markdown } });
  if (res.status >= 300) throw new Error(`${where} could not write: ${res.status} ${res.text}`);
  return { id: res.json.id ?? res.json.node?.id, word, title };
};
/** An attachment added on the device and linked in a note of its own. */
const attach = async () => {
  const bytes = `attachment ${randomUUID()}\n`.repeat(50);
  const url = await page().evaluate(async (text) => {
    const form = new FormData();
    form.append("file", new File([text], "attachment.txt", { type: "text/plain" }));
    const res = await fetch("/api/media", { method: "POST", body: form });
    const json = await res.json();
    if (!res.ok) throw new Error(JSON.stringify(json));
    return json.url;
  }, bytes);
  const res = await device("/api/nodes", { method: "POST", body: { title: "附件", markdown: `[附件](${url})` } });
  if (res.status >= 300) throw new Error(`no note for the attachment: ${res.text}`);
  return { url, bytes };
};
const serverHasNote = async ({ id, word }) => markdownOf(await phone.call(`/api/nodes/${id}`))?.includes(word) === true;
const serverHasFile = async ({ url, bytes }) => (await phone.call(url)).text === bytes;
const deviceHasNote = async ({ id, word }) => markdownOf(await device(`/api/nodes/${id}`))?.includes(word) === true;
const listed = async () => ((await phone.call("/api/peer/devices")).json?.devices ?? []).filter((d) => d.kind === "browser" && !d.revokedAt && d.standing !== "removed").length;
const hubState = async () => (await device("/api/peer/hub")).json;
/** Every file and IndexedDB value of the page's origin that holds `word`, read from a page of the same origin that does not start Onden. */
const storageHolding = async (word) => {
  const look = await rig.context.newPage();
  await look.goto(`${rig.site.base.replace(/\/$/, "")}/nothing-here`);
  const found = await look.evaluate(async (word) => {
    const found = [];
    const needle = new TextEncoder().encode(word);
    const holds = (bytes) => { for (let i = bytes.indexOf(needle[0]); i >= 0; i = bytes.indexOf(needle[0], i + 1)) if (needle.every((b, j) => bytes[i + j] === b)) return true; return false; };
    const inflated = async (bytes) => bytes[0] === 0x1f && bytes[1] === 0x8b ? new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()) : bytes;
    const look = async (where, value, depth = 0) => {
      if (value instanceof Blob) value = await value.arrayBuffer();
      if (value instanceof ArrayBuffer) value = new Uint8Array(value);
      if (ArrayBuffer.isView(value)) { if (holds(await inflated(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)))) found.push(where); return; }
      if (typeof value === "string") { if (value.includes(word)) found.push(where); return; }
      if (value && typeof value === "object" && depth < 6) for (const inner of Object.values(value)) await look(where, inner, depth + 1);
    };
    const walk = async (dir, path) => {
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind === "directory") await walk(handle, `${path}${name}/`);
        else await look(`opfs:${path}${name}`, await (await handle.getFile()).arrayBuffer());
      }
    };
    await walk(await navigator.storage.getDirectory(), "");
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise((ok, no) => { const r = indexedDB.open(name); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
      for (const store of db.objectStoreNames) {
        const values = await new Promise((ok, no) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
        for (const value of values) await look(`idb:${name}/${store}`, value);
      }
      db.close();
    }
    return found;
  }, word);
  await look.close();
  return found;
};

// ── the screen ────────────────────────────────────────────────────────────────────────────────────────────────────────
const dialog = () => page().getByRole("dialog", { name: "改回連著伺服器" });
const passwordField = () => dialog().getByLabel("你在伺服器的密碼");
const saysBlocked = () => dialog().getByText("什麼都沒有清掉。", { exact: true });
const openSettingsRow = async () => {
  if (!(await page().getByRole("button", { name: "改回連著伺服器…" }).isVisible())) {
    await page().locator(".app-topbar .topbar-settings").click();
    await page().getByRole("dialog").getByRole("button", { name: "資料與備份" }).first().click();
  }
};
/** Press 「改回連著伺服器…」 and wait for what the check says: the password box, or why not. */
const press = async () => {
  await openSettingsRow();
  await page().getByRole("button", { name: "改回連著伺服器…" }).click();
  await passwordField().or(saysBlocked()).first().waitFor({ timeout: 90_000 });
  return (await passwordField().isVisible()) ? "password" : "blocked";
};
const eraseWith = async (password) => {
  await passwordField().fill(password);
  await dialog().getByRole("button", { name: "清掉這台的那份" }).click();
};
const said = async () => (await dialog().innerText()).replace(/\s+/g, " ");
const close = async () => { await dialog().getByRole("button", { name: /^(關閉|取消)$/ }).click(); await dialog().waitFor({ state: "detached" }); };
const closeAll = async () => { for (let i = 0; i < 3 && (await page().getByRole("dialog").count()); i++) { await page().keyboard.press("Escape"); await sleep(200); } };
/** The copy went: the page left for the server's address. */
const leftForServer = () => page().waitForURL((url) => url.href.startsWith(hubUrl), { timeout: 90_000, waitUntil: "commit" }).then(() => true, () => false);

/** Pair this browser with the server and take its notes: a fresh browser version, or one just erased. */
const join_ = async (query) => {
  if (!(await openTab(query))) throw new Error("the browser version did not start");
  const shown = await device("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "瀏覽器" } });
  const request = new URL(shown.json.qr).searchParams.get("pair");
  await phone.call(`/api/peer/pair/${request}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await phone.ticket() } });
  await device("/api/peer/hub/collect", { method: "POST" });
  const joined = await device("/api/peer/hub/join", { method: "POST" });
  if (joined.status !== 200) throw new Error(`could not join: ${joined.text}`);
  await page().reload();
  await until(async () => (await device("/api/peer/hub")).json?.state === "joined", 120_000);
};
const synced = async () => (await device("/api/peer/hub/exchange", { method: "POST" })).json?.done === true;

try {
  await note("server", "伺服器原本的筆記");

  console.log("\n── everything sent: erased");
  await join_();
  const a = [await note("device", "瀏覽器寫的一"), await note("device", "瀏覽器寫的二")];
  const file = await attach();
  check("synced before", await synced());
  check("the browser's storage holds the words before (the scan can see them)", (await storageHolding(a[0].word)).length > 0);
  const before = await listed();
  check("the check passes and asks for the password", (await press()) === "password", await said());
  await eraseWith(PASSWORD);
  check("the page goes to the server's address", await leftForServer(), page().url());
  check("the server has every note", (await Promise.all(a.map(serverHasNote))).every(Boolean));
  check("the server has the attachment, byte for byte", await serverHasFile(file));
  check("the server lists one browser fewer", (await listed()) === before - 1, `${before} -> ${await listed()}`);
  await page().close();
  const remains = await storageHolding(a[0].word);
  check("nothing of the notes is left in IndexedDB or OPFS", remains.length === 0, remains.join(" "));
  await openTab();
  const readiness = (await device("/api/snapshot/readiness")).json;
  check("reopened, the browser version is a new one", (await hubState())?.state === "none" && readiness?.waiting === true && !(await deviceHasNote(a[0])), JSON.stringify(readiness));
  await page().close();

  console.log("\n── typed and pressed at once");
  await join_();
  const typed = await note("device", "剛打完字");
  await synced();
  await page().reload();
  await page().getByText("剛打完字", { exact: true }).first().click();
  const editor = page().locator(".cm-content").first();
  const justTyped = `typed-${Date.now()}`;
  // press only once the editor shows the words
  await until(async () => {
    if ((await editor.innerText()).includes(justTyped)) return true;
    await clickIntoEditor(editor);
    await page().keyboard.press("Control+End");
    await page().keyboard.type(`\n${justTyped}`);
    return (await editor.innerText()).includes(justTyped);
  }, 30_000);
  const answer = await press();
  const onServer = markdownOf(await phone.call(`/api/nodes/${typed.id}`))?.includes(justTyped) === true;
  console.log(`      it answered: ${answer}; the server has the typed words when it answered: ${onServer}`);
  check("pressed at once after typing: the password is asked only once the server has the words, else nothing is erased", answer === "blocked" || onServer, await said());
  check("nothing is erased yet", (await hubState())?.state === "joined" && (await deviceHasNote(typed)));
  await closeAll();

  console.log("\n── typed while cut off");
  cut(() => true);
  const offline = await note("device", "斷線中打的字");
  check("cut off: blocked", (await press()) === "blocked");
  console.log(`      it says: ${await said()}`);
  check("cut off: nothing erased, the words are here and not on the server", (await deviceHasNote(offline)) && !(await onCentre(offline.id)));
  cut(null);
  check("mended: the check passes", (await dialog().getByRole("button", { name: "重新確認" }).click(), await passwordField().waitFor({ timeout: 90_000 }).then(() => true, () => false)), await said());
  check("…and the server has the words by then", await serverHasNote(offline));
  await close();

  console.log("\n── an attachment not copied yet");
  // the list of files goes through; the file itself does not
  cut((path) => path.startsWith("/api/peer/media/") && path !== "/api/peer/media/manifest");
  const late = await attach();
  check("attachment not copied: blocked", (await press()) === "blocked", await said());
  console.log(`      it says: ${await said()}`);
  check("attachment not copied: nothing erased, the server does not have it", (await hubState())?.state === "joined" && !(await serverHasFile(late)));
  cut(null);
  await dialog().getByRole("button", { name: "重新確認" }).click();
  check("copied: the check passes", await passwordField().waitFor({ timeout: 90_000 }).then(() => true, () => false), await said());
  check("…and the server has it, byte for byte", await serverHasFile(late));

  console.log("\n── wrong password");
  await eraseWith("not the password");
  await dialog().getByRole("alert").waitFor({ timeout: 90_000 });
  console.log(`      it says: ${await said()}`);
  check("wrong password: nothing erased, still on the list and joined", (await listed()) === 1 && (await hubState())?.state === "joined" && (await deviceHasNote(offline)));
  await close();
  const after = await note("device", "密碼錯之後寫的");
  check("wrong password: still writing and syncing", (await synced()) && (await serverHasNote(after)));

  console.log("\n── new writes while the dialog asks for the password");
  check("the password is asked", (await press()) === "password", await said());
  const fromServer = await note("server", "對話框開著時伺服器寫的");
  const fromHere = await note("device", "對話框開著時瀏覽器寫的");
  cut((path) => path === "/api/peer/push");
  await eraseWith(PASSWORD);
  await saysBlocked().waitFor({ timeout: 90_000 }).catch(() => undefined);
  console.log(`      it says: ${await said()}`);
  check("a write that cannot be sent is found at the second check: nothing erased", (await saysBlocked().isVisible()) && (await listed()) === 1 && (await deviceHasNote(fromHere)) && !(await onCentre(fromHere.id)));
  cut(null);
  await dialog().getByRole("button", { name: "重新確認" }).click();
  await passwordField().waitFor({ timeout: 90_000 });
  check("…and sent once it can be", (await serverHasNote(fromHere)) && (await serverHasNote(fromServer)));

  console.log("\n── the removal reaches the server, its answer is lost");
  const mine = async () => ((await phone.call("/api/peer/devices")).json.devices).filter((d) => d.kind === "browser" && !d.revokedAt && d.standing !== "removed")[0].id;
  faults.set(`/api/peer/owner-devices/${await mine()}/remove`, { kind: "lose" });
  await eraseWith(PASSWORD);
  await dialog().getByRole("alert").waitFor({ timeout: 90_000 });
  console.log(`      it says: ${await said()}`);
  check("answer lost: the removal went through, nothing erased", fired.at(-1)?.startsWith("lose /api/peer/owner-devices/") && (await listed()) === 0 && (await deviceHasNote(fromHere)));
  await close();
  check("the same server, pressed again: the password is asked", (await press()) === "password", await said());
  await eraseWith(PASSWORD);
  check("…and the copy is erased", await leftForServer(), page().url());
  await page().close();
  check("nothing of it is left", (await storageHolding(fromHere.word)).length === 0);

  console.log("\n── the removal never arrives, then the server is restored from an older backup");
  await join_();
  await synced();
  await rig.stopCentre();
  cpSync(centreDir, backupDir, { recursive: true });
  await rig.startCentre();
  const newer = [await note("device", "備份之後寫的一"), await note("device", "備份之後寫的二")];
  check("sent after the backup", (await synced()) && (await serverHasNote(newer[0])));
  check("the password is asked", (await press()) === "password", await said());
  const removePath = `/api/peer/owner-devices/${await mine()}/remove`;
  cut((path) => path === removePath);
  await eraseWith(PASSWORD);
  await dialog().getByRole("alert").waitFor({ timeout: 90_000 });
  console.log(`      it says: ${await said()}`);
  check("the removal did not arrive: still listed, nothing erased", (await listed()) === 1 && (await deviceHasNote(newer[0])));
  await close();
  // restore: the older database, then a new node id, as scripts/restore.sh does
  await rig.stopCentre();
  rmSync(centreDir, { recursive: true, force: true });
  cpSync(backupDir, centreDir, { recursive: true });
  const renewed = spawnSync("npx", ["tsx", "-e", `import("./src/db.ts").then(async (m) => { await m.q("SELECT * FROM sync_renew_node_id()"); await m.pool.end(); })`], {
    cwd: backendDir, encoding: "utf8", timeout: 300_000,
    env: { ...process.env, VITEST: "", VITEST_WORKER_ID: "", ONDEN_DB_DRIVER: "pglite", ONDEN_PGLITE_DIR: centreDir, DATABASE_URL: "", LOG_LEVEL: "warn" },
  });
  check("the restored server takes a new node id", renewed.status === 0, renewed.stderr?.slice(-300));
  cut(null);
  await rig.startCentre();
  check("the restored server does not have what was written after the backup", !(await onCentre(newer[0].id)));
  for (let time = 1; time <= 3; time++) {
    const got = await press();
    console.log(`      press ${time}: ${await said()}`);
    check(`restored, press ${time}: not erasable`, got === "blocked" && (await dialog().getByRole("button", { name: "清掉這台的那份" }).count()) === 0);
    await close();
  }
  check("the words written after the backup are still here", (await Promise.all(newer.map(deviceHasNote))).every(Boolean));
  await page().close();
} catch (error) {
  check("the run finished", false, String(error?.stack ?? error).slice(0, 800));
  await page()?.screenshot({ path: join(folder, "failed.png") }).catch(() => undefined);
  console.log(`      screenshot: ${join(folder, "failed.png")}`);
}

// ── the removal never arrives and the server is put back to before the pairing, with the same node id ──
cut(null);
try {
  console.log("\n── the removal never arrives, then the server is put back to before the pairing (same node id)");
  await rig.context.close().catch(() => undefined);
  await rig.newProfile();
  await rig.stopCentre();
  rmSync(backupDir, { recursive: true, force: true });
  cpSync(centreDir, backupDir, { recursive: true });
  await rig.startCentre();
  const before = await listed();
  await join_();
  const only = await note("device", "只有這台有的");
  await synced();
  check("the password is asked", (await press()) === "password", await said());
  cut((path) => /^\/api\/peer\/owner-devices\/.+\/remove$/.test(path));
  await eraseWith(PASSWORD);
  await dialog().getByRole("alert").waitFor({ timeout: 90_000 });
  check("the removal did not arrive", (await listed()) === before + 1 && (await deviceHasNote(only)));
  await close();
  await rig.stopCentre();
  rmSync(centreDir, { recursive: true, force: true });
  cpSync(backupDir, centreDir, { recursive: true });
  cut(null);
  await rig.startCentre();
  check("the server knows neither the device nor its note", (await listed()) === before && !(await onCentre(only.id)));
  for (let time = 1; time <= 2; time++) {
    const got = await press();
    console.log(`      press ${time}: ${await said()}`);
    check(`put back to before the pairing, press ${time}: not erasable`, got === "blocked" && (await dialog().getByRole("button", { name: "清掉這台的那份" }).count()) === 0);
    check(`…and it says the server does not know this device, not that it removed it`, (await said()).includes("你的伺服器不認得這台") && !(await said()).includes("移出"), await said());
    await close();
  }
  check("the words are still here", await deviceHasNote(only));
} catch (error) {
  check("the run finished", false, String(error?.stack ?? error).slice(0, 800));
}

// ── off the list and the erase refused by the browser: what the reopened page says, in a browser profile of its own ──
// Both places the copy can be kept: OPFS (the usual one) and IndexedDB (a browser without it).
const refuseErasing = {
  opfs: () => { FileSystemDirectoryHandle.prototype.removeEntry = () => Promise.reject(new DOMException("refused by this test", "NoModificationAllowedError")); },
  indexeddb: () => { IDBObjectStore.prototype.clear = () => { throw new DOMException("refused by this test", "UnknownError"); }; },
};
for (const [store, query] of [["opfs", ""], ["indexeddb", "?store=indexeddb"]]) try {
  cut(null);
  console.log(`\n── the server's list removed this browser, the erase is refused (${store}), the page is reopened`);
  await rig.context.close().catch(() => undefined);
  await rig.newProfile();
  await join_(query);
  const before = await listed();
  const kept = await note("device", "清不掉之前寫的");
  await synced();
  check("the password is asked", (await press()) === "password", await said());
  // the browser refuses every removal inside the worker, as a broken storage would
  for (const worker of page().workers()) await worker.evaluate(refuseErasing[store]);
  await eraseWith(PASSWORD);
  await dialog().getByText("已經移出清單，但這台的資料還沒清掉。").waitFor({ timeout: 90_000 });
  console.log(`      it says: ${await said()}`);
  check("refused erase: off the list, the copy still here", (await listed()) === before - 1 && (await storageHolding(kept.word)).length > 0);
  // a narrower window draws Settings as another screen: the dialog stands outside it
  const wide = page().viewportSize();
  await page().setViewportSize({ width: 390, height: 780 });
  await sleep(500);
  check("the window narrows: the dialog is still there", await dialog().getByRole("button", { name: "重新打開" }).isVisible());
  await page().setViewportSize(wide);
  await dialog().getByRole("button", { name: "重新打開" }).click();
  await until(async () => (await device("/api/peer/hub")).json?.state === "joined", 120_000);
  check("reopened: the words are here", await deviceHasNote(kept));
  const removedLine = "這台已經從你的伺服器移出，這裡寫的不會送過去。";
  await openSettingsRow();
  check("reopened: the sync line says this device is off the server and what is written here is not sent", await page().getByText(removedLine).first().waitFor({ timeout: 90_000 }).then(() => true, () => false),
    (await page().getByRole("dialog").innerText()).replace(/\s+/g, " "));
  check("nothing written since: 「改回連著伺服器」 asks for the password again", (await press()) === "password", await said());
  await close();
  const since = await note("device", "移出之後寫的");
  check("written since: blocked, with the same words", (await press()) === "blocked" && (await said()).includes(removedLine), await said());
  check("…and again", (await dialog().getByRole("button", { name: "重新確認" }).click(), await saysBlocked().waitFor({ timeout: 90_000 }), (await said()).includes(removedLine)), await said());
  check("…nothing erased, the server never got it", (await deviceHasNote(since)) && !(await onCentre(since.id)));
} catch (error) {
  check("the run finished", false, String(error?.stack ?? error).slice(0, 800));
}
rmSync(folder, { recursive: true, force: true });
await rig.finish();
