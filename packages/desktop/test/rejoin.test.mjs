// 重新加入前清空這台（src/rejoin.mjs）。不變條件：有標記才清；整個資料庫原封不動留在 backups/ 裡、記成一份「重新加入」的備份（選單列得出、
// 自動清理不刪）；換上一個空的資料庫；中途任何一步被關掉，重開時接著做完，資料永遠在某一個地方，不會不見也不會被清兩次。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { dataLayout, ensureDataDirs } from "../src/dataLayout.mjs";
import { clearForRejoinIfAsked, REJOIN_ASKED, REJOIN_MARKER, settleRejoin } from "../src/rejoin.mjs";
import { listBackups, pruneBackups } from "../src/safeUpdate.mjs";

const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function freshLayout() {
  const root = mkdtempSync(join(tmpdir(), "onden-rejoin-"));
  dirs.push(root);
  const layout = dataLayout(join(root, "userData"));
  ensureDataDirs(layout);
  writeFileSync(join(layout.pgdata, "PG_VERSION"), "17");
  writeFileSync(join(layout.pgdata, "notes"), "the old database");
  return layout;
}
const ask = (layout) => writeFileSync(join(layout.root, REJOIN_MARKER), JSON.stringify({ askedAt: "x", kept: "kept-1.json" }));

describe("clearing this computer to join again", () => {
  it("does nothing without the marker", () => {
    const layout = freshLayout();
    assert.equal(clearForRejoinIfAsked(layout), null);
    assert.equal(readFileSync(join(layout.pgdata, "notes"), "utf8"), "the old database");
  });

  it("keeps the whole database in backups/, starts an empty one, and clears the marker", () => {
    const layout = freshLayout();
    ask(layout);
    const done = clearForRejoinIfAsked(layout, { now: new Date("2026-12-07T10:00:00Z") });
    assert.ok(done);
    assert.deepEqual(readdirSync(layout.pgdata), []);
    assert.equal(readFileSync(join(layout.backups, done.backup, "pgdata", "notes"), "utf8"), "the old database");
    assert.equal(existsSync(join(layout.root, REJOIN_MARKER)), false);
    const listed = listBackups(layout);
    assert.deepEqual(listed.map((b) => [b.name, b.kind]), [[done.backup, "rejoin"]]);
    // the restore menu lists it; automatic pruning never removes it
    pruneBackups(layout, 0);
    assert.deepEqual(listBackups(layout).map((b) => b.name), [done.backup]);
    // started again without a marker: nothing more happens
    assert.equal(clearForRejoinIfAsked(layout), null);
  });

  it("finishes a clearing that stopped after the database was moved and before it was recorded", () => {
    const layout = freshLayout();
    ask(layout);
    // as if Onden stopped right after step 2: the folder holds the database, no meta.json, no empty pgdata
    mkdirSync(layout.backups, { recursive: true });
    const half = join(layout.backups, "before-rejoin-20261207T100000Z");
    mkdirSync(half);
    renameSync(layout.pgdata, join(half, "pgdata"));
    // a startup prune in between does not touch it (not a .partial, not yet a backup)
    pruneBackups(layout, 0);
    assert.equal(existsSync(join(half, "pgdata", "notes")), true);
    const done = clearForRejoinIfAsked(layout);
    assert.equal(done?.backup, "before-rejoin-20261207T100000Z");
    assert.equal(readFileSync(join(half, "pgdata", "notes"), "utf8"), "the old database");
    assert.deepEqual(readdirSync(layout.pgdata), []);
    assert.deepEqual(listBackups(layout).map((b) => b.kind), ["rejoin"]);
  });

  it("a folder made and left empty is taken over: the database moves into it once", () => {
    const layout = freshLayout();
    ask(layout);
    mkdirSync(join(layout.backups, "before-rejoin-20261207T090000Z"), { recursive: true });
    const done = clearForRejoinIfAsked(layout);
    assert.equal(done?.backup, "before-rejoin-20261207T090000Z");
    assert.equal(readFileSync(join(layout.backups, done.backup, "pgdata", "notes"), "utf8"), "the old database");
    assert.equal(readdirSync(layout.backups).length, 1);
  });
  // C3：第 3 步（記成備份）之後、第 5 步（刪標記）之前被關掉，重開時那一次清空已做完：不得再搬一次（多出一份空的「重新加入前」備份，
  // 業主可能選到它、還原出空的資料庫），只把剩下的步驟做完。
  for (const [stoppedAfter, leaveEmptyPgdata] of /** @type {const} */ ([["step 3 (recorded, no new pgdata)", false], ["step 4 (empty pgdata made, marker still there)", true]])) {
    it(`stopped after ${stoppedAfter}: started again, it finishes without a second, empty backup`, () => {
      const layout = freshLayout();
      ask(layout);
      const first = clearForRejoinIfAsked(layout, { now: new Date("2026-12-07T10:00:00Z") });
      assert.ok(first);
      // put the clearing back to where it stopped: the marker is still there; pgdata is gone or empty
      ask(layout);
      if (!leaveEmptyPgdata) rmSync(layout.pgdata, { recursive: true, force: true });
      const again = clearForRejoinIfAsked(layout, { now: new Date("2026-12-07T10:05:00Z") });
      assert.equal(again?.backup, first.backup);
      assert.deepEqual(listBackups(layout).map((b) => b.name), [first.backup]);
      assert.equal(readFileSync(join(layout.backups, first.backup, "pgdata", "notes"), "utf8"), "the old database");
      assert.deepEqual(readdirSync(layout.pgdata), []);
      assert.equal(existsSync(join(layout.root, REJOIN_MARKER)), false);
    });
  }

  it("a second rejoin asked later still keeps its own backup (the earlier one does not swallow it)", () => {
    const layout = freshLayout();
    ask(layout);
    const first = clearForRejoinIfAsked(layout, { now: new Date("2026-12-07T10:00:00Z") });
    writeFileSync(join(layout.pgdata, "notes"), "the joined database");
    writeFileSync(join(layout.root, REJOIN_MARKER), JSON.stringify({ askedAt: "y", kept: "kept-2.json" }));
    const second = clearForRejoinIfAsked(layout, { now: new Date("2026-12-08T10:00:00Z") });
    assert.notEqual(second?.backup, first?.backup);
    assert.equal(readFileSync(join(layout.backups, second.backup, "pgdata", "notes"), "utf8"), "the joined database");
    assert.equal(listBackups(layout).length, 2);
  });
});

describe("settling the request after the shell asked to leave (settleRejoin)", () => {
  const request = (layout) => writeFileSync(join(layout.root, REJOIN_ASKED), "{}");

  it("a request alone clears nothing", () => {
    const layout = freshLayout();
    request(layout);
    assert.equal(clearForRejoinIfAsked(layout), null);
  });

  it("stayed: the request is dropped and nothing is cleared at the next start", () => {
    const layout = freshLayout();
    request(layout);
    settleRejoin(layout, false);
    assert.equal(existsSync(join(layout.root, REJOIN_ASKED)), false);
    assert.equal(clearForRejoinIfAsked(layout), null);
  });

  it("left: the next start clears this computer", () => {
    const layout = freshLayout();
    request(layout);
    settleRejoin(layout, true);
    assert.ok(clearForRejoinIfAsked(layout));
  });

  it("without a request nothing is written", () => {
    const layout = freshLayout();
    settleRejoin(layout, true);
    assert.equal(existsSync(join(layout.root, REJOIN_MARKER)), false);
  });
});
