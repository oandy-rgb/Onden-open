#!/usr/bin/env node
// The browser version as one of the owner's devices (transport batch 11; docs/architecture/proposals/own-node-transport-2026-11-22.md §3.3, row 11 of §6;
// backend browser/peerNode.ts), end to end: a centre (the backend's server.ts, its own process) and the browser version in Chromium (its backend in the page's
// worker, the build of `node scripts/build-browser.mjs --peer-test`), with a proxy between them that this script controls to lose an answer, cut a stream,
// hold a request, send one twice, reverse a bundle's pages or move the centre's clock.
//   node scripts/build-browser.mjs --peer-test   (repo root), then: node e2e/browser-app/peerNode.mjs [--dir dist-browser-peer-test]
// What is proved, in this order (each a PASS/FAIL line):
//   the first open makes nothing on its own (it waits for the server's notes); pairing through the owner's phone (the centre's routes, as the phone calls
//   them): a lost collect answer is collected again, the centre sees a device of kind "browser"; a join cut midway leaves the empty copy; a TAB KILLED after
//   the snapshot was taken in and before the centre heard of it finishes the join at the next open without a second snapshot; a TAB KILLED at a seeded
//   moment while the snapshot streams in (CHAOS_SEED, printed; part of the snapshot arrived, the tab is killed some milliseconds later) opens again as the
//   empty copy that waits for the join (nothing of the centre's, nothing held) and joins on the next press; the device holds the
//   centre's notes, still after a reload; one 「現在同步」 brings what each side wrote to the other, and the page's other requests are answered while the
//   exchange waits for the centre; a TAB KILLED after the centre took a step and before the device heard the answer exchanges again at the next open (no
//   "two copies of this device"); a pull answer cut midway, a push sent twice, a bundle whose pages come in reverse order, and the centre's clock 11 minutes
//   ahead or behind each end in a refusal or a retry that leaves the device's notes as they were, and a normal exchange after them goes through; a write on
//   the device reaches the centre by itself (the schedule); a device removed on the centre is refused and changes nothing.
// "Killed" is Worker.terminate() with the page's "save now" withheld (as crashReopen.mjs): nothing the page would do on a normal close happens.
// The centre runs on an in-memory PGlite (its process's own; the real-Postgres centre is covered by the desktop's two-process test).
// Exit code 1 when a check fails; 2 when the browser cannot start or the build is not the --peer-test one.
import { seedFrom } from "../../../../scripts/lib/testSeed.mjs";
import { randomUUID } from "node:crypto";
import { sleep, startPeerRig, until } from "./helpers/peerRig.mjs";

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
// the seed of the one seeded step (a tab killed while the snapshot streams in); a failure is replayed with the same CHAOS_SEED
const SEED = seedFrom("CHAOS_SEED");
const seeded = (() => { let a = SEED >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
console.log(`CHAOS_SEED=${SEED} (replay: CHAOS_SEED=${SEED} node e2e/browser-app/peerNode.mjs)`);
const rig = await startPeerRig({ dir: arg("--dir", "dist-browser-peer-test") });
const { check, phone, hubUrl, faults, release, fired, passed, device, openTab, killTab, make, onCentre, onDevice } = rig;
const syncNow = () => device("/api/peer/hub/exchange", { method: "POST" });

try {
  check("the browser version starts", await openTab());
  // the first open, and the join screen there: this build is one of the owner's devices; it waits for the server's notes and makes nothing on its own
  const readiness = await device("/api/snapshot/readiness");
  check("the first open makes nothing on its own (it waits for the server's notes)", readiness.json?.ready === true && readiness.json?.waiting === true, readiness.text);
  check("the join screen is there", (await device("/api/peer/hub")).json?.state === "none");
  check("the jobs with outside effects cannot be moved to the browser", (await device("/api/peer/hub/duty", { method: "POST", body: { here: true } })).status === 404);

  const made = [];
  for (const title of ["第一則", "Second note", "第三則：有內文"]) made.push(await make("centre", title));

  // pairing: the device shows the QR text and six digits; the phone reads the request (a browser), types the digits with the password
  const shown = await device("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "平板的瀏覽器" } });
  check("pairing starts from the browser (a cross-origin call the centre allows)", shown.status === 200 && shown.json?.state === "pairing", shown.text);
  const requestId = new URL(shown.json.qr).searchParams.get("pair");
  const request = await phone.call(`/api/peer/pair/${requestId}`);
  check("the phone sees a device of kind browser", request.json?.kind === "browser" && request.json?.name === "平板的瀏覽器", request.text);
  const confirmed = await phone.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await phone.ticket() } });
  check("the owner confirms on the phone", confirmed.status === 200, confirmed.text);
  faults.set("/api/peer/pair/collect", { kind: "lose" });
  const lost = await device("/api/peer/hub/collect", { method: "POST" });
  check("a lost collect answer is a failure, still pairing", lost.status >= 400 && fired.at(-1) === "lose /api/peer/pair/collect" && (await device("/api/peer/hub")).json?.state === "pairing", lost.text);
  const collected = await device("/api/peer/hub/collect", { method: "POST" });
  check("asking again collects the credential", collected.json?.state === "added", collected.text);

  // the tab killed at a seeded moment while the snapshot streams in: never past its last line, so the join cannot have finished (the cut and the kill below
  // cover the rest); the copy opens again empty and waiting, holding none of the centre's notes
  const fraction = Math.round(seeded() * 980) / 1000, waitMs = Math.floor(seeded() * 1500);
  faults.set("/api/peer/snapshot", { kind: "cutKill", fraction, waitMs, then: killTab });
  await device("/api/peer/hub/join", { method: "POST" }).catch(() => undefined);
  await until(async () => fired.at(-1) === "cutKill /api/peer/snapshot", 120_000);
  check(`the tab opens again after it was killed while the snapshot streamed in (${Math.round(fraction * 100)}% of it, ${waitMs} ms later)`, await openTab());
  const killedMidway = { hub: (await device("/api/peer/hub")).json?.state, readiness: (await device("/api/snapshot/readiness")).json, held: await Promise.all(made.map(onDevice)) };
  check("…it is still added, and waits for the join with nothing held and none of the centre's notes",
    killedMidway.hub === "added" && killedMidway.readiness?.ready === true && killedMidway.readiness?.waiting === true
      && Object.values(killedMidway.readiness?.holds ?? { x: 1 }).every((n) => n === 0) && killedMidway.held.every((x) => !x), JSON.stringify(killedMidway));

  faults.set("/api/peer/snapshot", { kind: "cut", after: 200 });
  const cut = await device("/api/peer/hub/join", { method: "POST" });
  check("a join cut midway fails and leaves the empty copy", cut.status >= 400 && fired.at(-1) === "cut /api/peer/snapshot" && (await device("/api/peer/hub")).json?.state === "added" && (await device("/api/snapshot/readiness")).json?.ready === true, cut.text);

  // the tab is killed after the snapshot was taken in, before the centre heard of the join; the next open finishes the join without a second snapshot
  faults.set("/api/peer/joined", { kind: "hold", then: killTab });
  await device("/api/peer/hub/join", { method: "POST" }).catch(() => undefined);
  await until(async () => fired.at(-1) === "hold /api/peer/joined", 120_000);
  const snapshotsTaken = passed.filter((p) => p === "/api/peer/snapshot").length;
  // the held requests never enter `passed`: a /api/peer/joined after this point is the one that finishes the join
  const sinceHeld = passed.length;
  release("/api/peer/joined");
  check("the tab opens again after it was killed in the middle of the join", await openTab());
  const afterKill = await device("/api/peer/hub");
  check("after the kill the device is still added (the copy holds the credential)", afterKill.json?.state === "added", afterKill.text);
  const joined = await device("/api/peer/hub/join", { method: "POST" });
  // not "the last request": the joined device goes on to ask the centre other things (whether its rooms are open), when it likes
  check("the join finishes by telling the centre the kept cut, without a second snapshot", joined.status === 200 && passed.filter((p) => p === "/api/peer/snapshot").length === snapshotsTaken && passed.slice(sinceHeld).includes("/api/peer/joined"), joined.text);
  check("joined", (await device("/api/peer/hub")).json?.state === "joined");
  const allThere = async () => (await Promise.all(made.map(onDevice))).every(Boolean);
  check("the device holds the centre's notes", await allThere());
  await rig.page.reload();
  await until(async () => (await device("/api/browser-app/state")).status === 200, 120_000);
  check("…still after a reload", await allThere());

  // one 「現在同步」 both ways; the page's requests are answered while the exchange waits for the centre (it does not hold the worker's queue)
  const fromCentre = await make("centre", "寫在伺服器");
  const fromDevice = await make("device", "寫在瀏覽器");
  faults.set("/api/peer/pull", { kind: "delay", ms: 4000 });
  const exchanging = syncNow();
  await until(async () => fired.at(-1) === "delay /api/peer/pull", 30_000);
  const t0 = Date.now();
  const meanwhile = await device(`/api/nodes/${fromDevice}`);
  const waited = Date.now() - t0;
  check("a page request is answered while the exchange waits for the centre", meanwhile.status === 200 && waited < 2000, `${waited} ms`);
  const report = await exchanging;
  check("「現在同步」 goes through", report.status === 200 && report.json?.done === true, report.text);
  check("the centre's note reached the browser, and the browser's the centre", (await onDevice(fromCentre)) && (await onCentre(fromDevice)));

  // the tab is killed after the centre took a step (and its turn code) and before the browser heard the answer: the next open exchanges again
  const beforeKill = await make("device", "關分頁之前寫的");
  faults.set("/api/peer/have", { kind: "lose", then: killTab });
  await syncNow().catch(() => undefined);
  await until(async () => fired.at(-1) === "lose /api/peer/have", 30_000);
  check("the tab opens again after it was killed in the middle of an exchange", await openTab());
  const again = await syncNow();
  check("the exchange after the kill goes through (not taken for a second copy of this device)", again.json?.done === true, again.text);
  check("what was written before the kill reached the centre", await onCentre(beforeKill));

  // the faults of the exchange (batch 9's, through the network): each ends in a refusal or a retry, the device's notes stay as they were, and a normal
  // exchange after it goes through. Only the centre writes here (the push sent twice aside): a write on the device would start the device's own schedule
  // within seconds, and its exchange could meet the fault meant for this one
  const faultCases = [
    ["a pull answer cut midway", "/api/peer/pull", { kind: "cut", after: 200 }],
    ["a push sent twice", "/api/peer/push", { kind: "twice" }],
    ["a bundle whose pages come in reverse order", "/api/peer/pull", { kind: "rewrite", edit: (pages) => (Array.isArray(pages) ? [...pages].reverse() : pages) }],
    ["the centre's clock 11 minutes ahead", "/api/peer/have", { kind: "rewrite", edit: (a) => ({ ...a, wall: a.wall + 11 * 60_000 }) }, "peer_clock_apart"],
    ["the centre's clock 11 minutes behind", "/api/peer/have", { kind: "rewrite", edit: (a) => ({ ...a, wall: a.wall - 11 * 60_000 }) }, "peer_clock_apart"],
  ];
  for (const [what, path, fault, expected] of faultCases) {
    const there = await make("centre", `伺服器：${what}`);
    const here = fault.kind === "twice" ? await make("device", `瀏覽器：${what}`) : null;
    faults.set(path, fault);
    const hit = await syncNow();
    const refused = hit.json?.done === false;
    // a refusal takes nothing in here; a fault the exchange took in its stride (a push sent twice) brings the centre's note in
    const took = await onDevice(there);
    check(`${what}: ${refused ? `refused (${hit.json?.code}), nothing taken in` : "taken"}`, fired.at(-1)?.endsWith(path) && took === !refused && (!expected || hit.json?.code === expected), hit.text);
    const next = await syncNow();
    check(`${what}: the next exchange goes through`, next.json?.done === true && (await onDevice(there)) && (here === null || (await onCentre(here))) && (await device("/api/peer/hub")).json?.sync?.standing === "synced", next.text);
  }

  // by itself: a write on the device reaches the centre once quiet for 5 seconds, with no 「現在同步」
  const byItself = await make("device", "自己送出");
  check("the schedule sends a write by itself within 40 seconds", await until(() => onCentre(byItself), 40_000));
  check("the sync line says synced", (await device("/api/peer/hub")).json?.sync?.standing === "synced");

  // removed on the centre: the device is refused and its notes stay as they were
  const devices = (await phone.call("/api/peer/devices")).json?.devices ?? [];
  const mine = devices.find((d) => d.kind === "browser");
  check("the phone lists the browser among the owner's devices", Boolean(mine), JSON.stringify(devices.map((d) => d.kind)));
  if (mine) {
    await phone.call(`/api/peer/devices/${mine.id}`, { method: "DELETE" });
    const afterRemoval = await make("centre", "移除之後寫在伺服器");
    const fromRemoved = await make("device", "移除之後寫在瀏覽器");
    const refused = await syncNow();
    check("a removed browser is refused", refused.json?.done === false, refused.text);
    check("…nothing is taken either way", !(await onDevice(afterRemoval)) && !(await onCentre(fromRemoved)));
  }
} catch (error) {
  check("the run finished", false, String(error?.stack ?? error).slice(0, 800));
} finally {
  await rig.finish();
}
